import { createHash } from 'node:crypto'
import { cp, readFile, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodeBundle, packScraper } from '@university-social/scraper-host'
import type { CatalogueEntry } from '../src/main/scraper/catalogue'

/** The sample scraper (invented data, contacts nothing) and a local server standing in for GitHub releases. */
export const SAMPLE_DIR = fileURLToPath(new URL('../../packages/scraper-host/examples/sample-node/', import.meta.url))

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

export const releaseUrl = (version: string): string =>
  `https://github.com/test-owner/sample-scraper/releases/download/v${version}/sample-node-${version}.scraper.gz`

/** A copy of the sample at another version, packed into a release file. */
export async function sampleRelease(work: string, version = '1.0.0'): Promise<Buffer> {
  const dir = join(work, `source-${version}`)
  await cp(SAMPLE_DIR, dir, { recursive: true })
  const manifest = join(dir, 'scraper.json')
  await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('"version": "1.0.0"', `"version": "${version}"`))
  return encodeBundle(await packScraper(dir))
}

export function sampleEntry(bytes: Buffer, version = '1.0.0'): CatalogueEntry {
  return {
    id: 'sample-node',
    name: 'Sample College',
    repository: 'test-owner/sample-scraper',
    status: 'draft',
    release: { version, url: releaseUrl(version), size: bytes.length, sha256: sha256(bytes) },
  }
}

export interface Reply {
  status?: number
  headers?: Record<string, string>
  body?: Buffer
  /** Keep the response open after the body. */
  hang?: boolean
}

/**
 * A real HTTP server. The returned `fetch` sends `https://<host>/<path>` to it
 * as `/<host>/<path>`, so the installer is tested with real GitHub addresses
 * and has no test switch of its own.
 */
export async function fakeGitHub() {
  const replies = new Map<string, Reply>()
  const requested: string[] = []
  const server: Server = createServer((request, response) => {
    const url = `https:/${request.url}`
    requested.push(url)
    const reply = replies.get(url) ?? { status: 404 }
    response.writeHead(reply.status ?? 200, reply.headers)
    if (reply.hang) response.write(reply.body ?? Buffer.alloc(0))
    else response.end(reply.body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    requested,
    reply: (url: string, reply: Reply) => replies.set(url, reply),
    fetch: (url: string, init: RequestInit) => {
      const target = new URL(url)
      return fetch(`http://127.0.0.1:${port}/${target.protocol === 'https:' ? '' : 'insecure/'}${target.host}${target.pathname}`, init)
    },
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
