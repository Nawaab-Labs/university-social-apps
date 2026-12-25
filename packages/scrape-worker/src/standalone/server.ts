/**
 * The local page (scrape-worker.md SW-02). It listens on loopback unless told
 * otherwise, and then asks for the access token printed at start. Requests
 * must name a host that cannot be rebound and carry a header no other site can
 * send. Nothing about a request is logged.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import type { Jobs } from './jobs.js'
import type { Scraper } from './scrapers.js'

const MAX_BODY_BYTES = 8 * 1024
const HEADER = 'x-scrape-worker'

const PAGES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
}

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
}

export const isLoopback = (host: string): boolean => host === '::1' || host === 'localhost' || (isIP(host) === 4 && host.startsWith('127.'))

/** A name from the Host header, without the port. */
function hostName(header: string): string {
  if (header.startsWith('[')) return header.slice(1, header.indexOf(']'))
  return (header.split(':')[0] ?? '').toLowerCase()
}

/** DNS rebinding needs a domain name of the attacker's, so addresses and localhost are safe. */
export function hostAllowed(header: string | undefined, extra: string[]): boolean {
  if (!header) return false
  const name = hostName(header)
  return name === 'localhost' || name.endsWith('.localhost') || isIP(name) !== 0 || extra.includes(name)
}

export interface ServerOptions {
  host: string
  jobs: Jobs
  scrapers: () => Promise<Scraper[]>
  allowedHosts?: string[]
  /** Required unless `host` is loopback; made when not given. */
  token?: string
}

export function createStandaloneServer({ host, jobs, scrapers, allowedHosts = [], token }: ServerOptions) {
  const accessToken = isLoopback(host) ? token : (token ?? randomBytes(24).toString('base64url'))

  const send = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
    const text = body === null ? '' : JSON.stringify(body)
    response.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...headers })
    response.end(text)
  }

  const authorised = (request: IncomingMessage): boolean => {
    if (!accessToken) return true
    const given = Buffer.from(request.headers.authorization ?? '')
    const wanted = Buffer.from(`Bearer ${accessToken}`)
    return given.length === wanted.length && timingSafeEqual(given, wanted)
  }

  const sameOrigin = (request: IncomingMessage): boolean => {
    const { origin, host: requestHost } = request.headers
    const site = request.headers['sec-fetch-site']
    if (site && site !== 'same-origin' && site !== 'none') return false
    return origin === undefined || origin === `http://${requestHost}` || origin === `https://${requestHost}`
  }

  async function readBody(request: IncomingMessage): Promise<Record<string, unknown> | null> {
    if (!(request.headers['content-type'] ?? '').startsWith('application/json')) return null
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) return null
      chunks.push(chunk)
    }
    try {
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  async function api(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (!request.headers[HEADER] || !sameOrigin(request)) return send(response, 403, { error: 'forbidden' })
    if (!authorised(request)) return send(response, 401, { error: 'token_needed' })
    const method = request.method

    if (path === '/api/scrapers' && method === 'GET') {
      return send(response, 200, (await scrapers()).map(({ key, builtin, manifest }) => ({
        key, builtin, name: manifest.name, version: manifest.version, status: manifest.status, credentials: manifest.credentials,
      })))
    }
    if (path === '/api/jobs' && method === 'POST') {
      const body = await readBody(request)
      const scraper = body && (await scrapers()).find((candidate) => candidate.key === body.scraper)
      if (!body || !scraper || typeof body.credentials !== 'object' || body.credentials === null) return send(response, 400, { error: 'bad_request' })
      // A mounted scraper runs with the person's rights and receives their details: they must say yes.
      if (!scraper.builtin && body.trust !== true) return send(response, 400, { error: 'trust_needed' })
      try {
        const job = jobs.add(scraper, body.credentials as Record<string, unknown>)
        return job ? send(response, 202, { id: job.id }) : send(response, 429, { error: 'queue_full' })
      } catch (error) {
        if (error instanceof TypeError) return send(response, 400, { error: 'bad_details', message: error.message })
        throw error
      }
    }
    const match = /^\/api\/jobs\/([0-9a-f]{32})(\/code)?$/.exec(path)
    const job = match ? jobs.get(match[1]!) : undefined
    if (!job) return send(response, 404, { error: 'not_found' })
    if (match![2] && method === 'POST') {
      const body = await readBody(request)
      const code = typeof body?.code === 'string' ? body.code.trim() : ''
      if (!code || code.length > 64) return send(response, 400, { error: 'bad_request' })
      return jobs.answer(job.id, code) ? send(response, 204, null) : send(response, 409, { error: 'no_code_wanted' })
    }
    if (!match![2] && method === 'GET') return send(response, 200, job)
    if (!match![2] && method === 'DELETE') {
      jobs.remove(job.id)
      return send(response, 204, null)
    }
    return send(response, 405, { error: 'method_not_allowed' })
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = (request.url ?? '/').split('?')[0]!
    if (!hostAllowed(request.headers.host, allowedHosts)) return send(response, 421, { error: 'unknown_host' })
    if (path === '/healthz') return send(response, 200, { ok: true })
    if (path.startsWith('/api/')) return api(request, response, path)
    const page = Object.hasOwn(PAGES, path) ? PAGES[path] : undefined
    if (!page || request.method !== 'GET') return send(response, 404, { error: 'not_found' })
    response.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': page[1] })
    response.end(await readFile(new URL(`./public/${page[0]}`, import.meta.url)))
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) send(response, 500, { error: 'failed' })
      else response.end()
    })
  })
  server.requestTimeout = 30_000
  return { server, token: accessToken }
}
