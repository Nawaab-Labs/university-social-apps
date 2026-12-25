import { request as httpRequest, type Server } from 'node:http'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createJobs } from '../src/standalone/jobs.js'
import { runScrapeCli } from '../src/standalone/scrapeCli.js'
import { listScrapers } from '../src/standalone/scrapers.js'
import { createStandaloneServer, hostAllowed, isLoopback } from '../src/standalone/server.js'
import { fakeScraper } from './fakeScraper.js'

let folder: string
let server: Server
let port: number
let token: string
const jobs = createJobs()

beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'scrapers-'))
  await mkdir(path.join(folder, 'fake'))
  for (const [name, content] of Object.entries(fakeScraper)) await writeFile(path.join(folder, 'fake', name), content)
  const made = createStandaloneServer({ host: '0.0.0.0', jobs, scrapers: () => listScrapers(folder) })
  server = made.server
  token = made.token!
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
})
afterAll(() => { jobs.close(); server.close() })

function call(method: string, url: string, { body, headers = {} }: { body?: unknown; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; body: any; headers: Record<string, unknown> }>((resolve, reject) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const request = httpRequest({ port, method, path: url, headers: { 'x-scrape-worker': '1', authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (response) => {
      let text = ''
      response.on('data', (chunk) => { text += chunk })
      response.on('end', () => {
        const json = String(response.headers['content-type']).startsWith('application/json') && text ? JSON.parse(text) : text
        resolve({ status: response.statusCode!, body: json, headers: response.headers })
      })
    })
    request.on('error', reject)
    request.end(body ? JSON.stringify(body) : undefined)
  })
}

async function until(id: string, ready: (job: any) => boolean) { // eslint-disable-line @typescript-eslint/no-explicit-any
  for (let i = 0; i < 200; i++) {
    const { body } = await call('GET', `/api/jobs/${id}`)
    if (ready(body)) return body
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('timed out')
}

describe('the local page', () => {
  it('needs a token only when bound wider than loopback', () => {
    expect(['127.0.0.1', '::1', 'localhost'].map(isLoopback)).toEqual([true, true, true])
    expect(isLoopback('0.0.0.0')).toBe(false)
    expect(createStandaloneServer({ host: '127.0.0.1', jobs, scrapers: async () => [] }).token).toBeUndefined()
    expect(token.length).toBeGreaterThanOrEqual(32)
  })

  it('refuses a rebound host name', async () => {
    expect(hostAllowed('localhost:8080', [])).toBe(true)
    expect(hostAllowed('[::1]:8080', [])).toBe(true)
    expect(hostAllowed('192.168.1.5', [])).toBe(true)
    expect(hostAllowed('evil.example', [])).toBe(false)
    expect((await call('GET', '/api/scrapers', { headers: { host: 'evil.example' } })).status).toBe(421)
  })

  it('refuses cross-site requests and a missing or wrong token', async () => {
    expect((await call('GET', '/api/scrapers', { headers: { origin: 'http://evil.example' } })).status).toBe(403)
    expect((await call('GET', '/api/scrapers', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
    expect((await call('GET', '/api/scrapers', { headers: { 'x-scrape-worker': '' } })).status).toBe(403)
    expect((await call('GET', '/api/scrapers', { headers: { authorization: 'Bearer nope' } })).status).toBe(401)
    const page = await call('GET', '/', { headers: { authorization: '' } })
    expect(page.status).toBe(200)
    expect(page.headers['content-security-policy']).toContain("default-src 'none'")
  })

  it('runs a mounted scraper only when trusted, shows its code and returns the records', async () => {
    const list = (await call('GET', '/api/scrapers')).body
    expect(list.map((item: { key: string }) => item.key)).toEqual(['msrit', 'mounted:fake'])
    const start = { scraper: 'mounted:fake', credentials: { username: 'u' } }
    expect((await call('POST', '/api/jobs', { body: start })).body).toEqual({ error: 'trust_needed' })
    const { id } = (await call('POST', '/api/jobs', { body: { ...start, trust: true } })).body
    const waiting = await until(id, (job) => job.code)
    expect(waiting.code.mime).toBe('image/png')
    expect((await call('POST', `/api/jobs/${id}/code`, { body: { code: 'AB12' } })).status).toBe(204)
    const done = await until(id, (job) => job.status === 'completed')
    expect(done.result.records).toEqual({ typed: 'AB12' })
    expect(done.code).toBeUndefined()
    expect((await call('DELETE', `/api/jobs/${id}`)).status).toBe(204)
    expect((await call('GET', `/api/jobs/${id}`)).status).toBe(404)
  })

  it('bounds the queue', () => {
    const slow = createJobs({ run: () => new Promise(() => {}) })
    const scraper = { key: 'k', dir: '.', builtin: true, manifest: { credentials: [] } } as never
    const added = Array.from({ length: 5 }, () => slow.add(scraper, {}))
    expect(added.map(Boolean)).toEqual([true, true, true, true, false])
    slow.close()
  })
})

describe('the command line', () => {
  it('reads details and the code from input and writes only the result to output', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const status = new PassThrough()
    let out = ''
    output.on('data', (chunk) => { out += chunk })
    let said = ''
    status.on('data', (chunk) => { said += chunk; if (said.includes('type the code') && !input.writableEnded) input.end('CD34\n') })
    input.write('{"username":"u"}\n')
    const code = await runScrapeCli(['--scraper', 'mounted:fake', '--trust'], { SCRAPERS_DIR: folder }, { input, output, status })
    expect(code).toBe(0)
    expect(JSON.parse(out).records).toEqual({ typed: 'CD34' })
    expect(said).not.toContain('CD34')
  })

  it('puts the result on stdout when the output file cannot be written', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const status = new PassThrough()
    let out = ''
    let said = ''
    output.on('data', (chunk) => { out += chunk })
    status.on('data', (chunk) => { said += chunk; if (said.includes('type the code') && !input.writableEnded) input.end('CD34\n') })
    input.write('{"username":"u"}\n')
    const missing = path.join(folder, 'no-such-folder', 'records.json')
    const code = await runScrapeCli(['--scraper', 'mounted:fake', '--trust', '--out', missing], { SCRAPERS_DIR: folder }, { input, output, status })
    expect(code).toBe(2)
    expect(JSON.parse(out).records).toEqual({ typed: 'CD34' })
    expect(said).toContain('Cannot write')
  })
})
