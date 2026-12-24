/** The built worker as a process, against a fake server and a fake portal. */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const cli = path.join(here, '..', 'dist', 'cli.js')
const preload = path.join(here, 'fixtures', 'fakePortal.mjs')

interface Seen { method: string; path: string; auth: string; body: Record<string, unknown> | null }

const job = (id: string, usn: string) => ({ id, kind: 'private_details', usn, dob_dd: '07', dob_mm: '08', dob_yyyy: '2001', second_factor_type: 'mother_mobile', second_factor_value: '5551234567', attempts: 1 })

let server: Server
let seen: Seen[]
let queue: ReturnType<typeof job>[]
let dir: string
let child: ChildProcess | undefined
let output: string
/** How long the release route takes; null means it never answers. */
let releaseDelayMs: number | null
let releasedAt: number[]

beforeEach(async () => {
  seen = []
  queue = []
  output = ''
  releaseDelayMs = 0
  releasedAt = []
  dir = await mkdtemp(path.join(tmpdir(), 'worker-process-'))
  await writeFile(path.join(dir, 'token'), 'fake-identity-token\n')
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const route = request.url!
      const text = Buffer.concat(chunks).toString('utf8')
      seen.push({ method: request.method!, path: route, auth: request.headers.authorization ?? '', body: text ? JSON.parse(text) as Record<string, unknown> : null })
      const reply = (body: unknown, status = 200): void => {
        response.writeHead(status, { 'Content-Type': 'application/json' })
        response.end(status === 204 ? undefined : JSON.stringify(body))
      }
      if (route === '/api/worker/pipeline/jobs/claim') {
        const next = queue.shift()
        return next ? reply({ job: next }) : reply(null, 204)
      }
      if (route.endsWith('/release')) {
        // Counted only if the worker was still there to hear the answer.
        if (releaseDelayMs !== null) setTimeout(() => { if (!response.destroyed) { releasedAt.push(Date.now()); reply({}) } }, releaseDelayMs)
        return
      }
      reply({})
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
})

afterEach(async () => {
  child?.kill('SIGKILL')
  server.closeAllConnections()
  server.close()
  await rm(dir, { recursive: true, force: true })
})

function start(extra: Record<string, string> = {}): Promise<number | null> {
  child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, cli, 'managed'], {
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      WORKER_API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      WORKER_AUTH_MODE: 'oidc-file',
      WORKER_IDENTITY_TOKEN_FILE: path.join(dir, 'token'),
      PORTAL_SESSION_REUSE_DIR: path.join(dir, 'bu-portal-sessions'),
      POLL_INTERVAL_MS: '100',
      SHUTDOWN_GRACE_MS: '300',
      ...extra,
    },
  })
  child.stdout!.on('data', (chunk: Buffer) => { output += chunk.toString() })
  child.stderr!.on('data', (chunk: Buffer) => { output += chunk.toString() })
  return new Promise((resolve) => child!.once('exit', (code) => resolve(code)))
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out. Worker output:\n${output}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const done = (id: string) => (entry: Seen) => entry.method === 'PATCH' && entry.path === `/api/worker/pipeline/jobs/${id}` && entry.body?.status === 'done'
const released = (id: string) => (entry: Seen) => entry.path === `/api/worker/pipeline/jobs/${id}/release`

function expectNoPersonalValues(): void {
  for (const value of ['5551234567', 'sample@example.test', 'fake-identity-token', '1XX00XX001', '1XX00XX999']) expect(output).not.toContain(value)
}

// Windows has no SIGTERM to handle; the worker runs in a Linux container.
describe.skipIf(process.platform === 'win32')('managed worker process', () => {
  it('claims, posts results, completes, and releases the unfinished job on SIGTERM', async () => {
    queue = [job('first', '1XX00XX001'), job('second', '1XX00XX999')]
    const exit = start()
    await until(() => seen.some(done('first')) && seen.some((entry) => entry.body?.stage === 'login' && entry.path.endsWith('/second')))
    child!.kill('SIGTERM')
    expect(await exit).toBe(0)

    const results = seen.findIndex((entry) => entry.path === '/api/worker/results')
    expect(results).toBeGreaterThan(-1)
    expect(results).toBeLessThan(seen.findIndex(done('first')))
    expect(seen.find(released('second'))?.body).toEqual({ attempt: 1 })
    expect(seen.some(released('first'))).toBe(false)
    expect(seen.some(done('second'))).toBe(false)
    expect(seen.some((entry) => entry.method === 'DELETE' && entry.path.startsWith('/api/worker/heartbeat'))).toBe(true)
    expect(new Set(seen.map((entry) => entry.auth))).toEqual(new Set(['Bearer fake-identity-token']))
    expectNoPersonalValues()
  })

  it('runs one execution from the job variables and exits', async () => {
    const exit = start({
      SCRAPE_KIND: 'private_details', SCRAPE_JOB_ID: 'single', SCRAPE_ATTEMPT: '1', SCRAPE_USN: '1XX00XX001',
      SCRAPE_DD: '07', SCRAPE_MM: '08', SCRAPE_YYYY: '2001',
      SCRAPE_SECOND_FACTOR_TYPE: 'mother_mobile', SCRAPE_SECOND_FACTOR_VALUE: '5551234567',
    })
    expect(await exit).toBe(0)
    expect(seen.some(done('single'))).toBe(true)
    expect(seen.some((entry) => entry.path === '/api/worker/pipeline/jobs/claim')).toBe(false)
    expectNoPersonalValues()
  })

  const execution = (usn: string, extra: Record<string, string>) => start({
    SCRAPE_USN: usn, SCRAPE_DD: '07', SCRAPE_MM: '08', SCRAPE_YYYY: '2001',
    SCRAPE_SECOND_FACTOR_TYPE: 'mother_mobile', SCRAPE_SECOND_FACTOR_VALUE: '5551234567',
    // The default of one execution.
    SHUTDOWN_GRACE_MS: '',
    ...extra,
  })
  const loggingIn = () => seen.some((entry) => entry.body?.stage === 'login')

  it('releases a stage that fails during the grace period before exiting', async () => {
    releaseDelayMs = 1000
    const exit = execution('1XX00XX998', { SCRAPE_KIND: 'private_details', SCRAPE_JOB_ID: 'single', SCRAPE_ATTEMPT: '3' })
    await until(loggingIn)
    child!.kill('SIGTERM')
    expect(await exit).toBe(0)
    expect(releasedAt).toHaveLength(1)
    expect(seen.find(released('single'))?.body).toEqual({ attempt: 3 })
    expect(seen.some((entry) => entry.body?.status === 'error')).toBe(false)
  })

  it('releases the later stages when the running one completes during the grace period', async () => {
    releaseDelayMs = 1000
    const usn = '1XX00XX997'
    const first = `${usn}::initial_academics`
    const second = `${usn}::private_details`
    const exit = execution(usn, {
      SCRAPE_STAGES: JSON.stringify([{ id: first, kind: 'initial_academics', attempt: 2 }, { id: second, kind: 'private_details', attempt: 4 }]),
    })
    await until(loggingIn)
    child!.kill('SIGTERM')
    expect(await exit).toBe(0)
    const release = (id: string) => seen.find(released(encodeURIComponent(id)))
    expect(seen.some(done(encodeURIComponent(first)))).toBe(true)
    expect(release(second)?.body).toEqual({ attempt: 4 })
    // The finished one is offered too; the server refuses it.
    expect(release(first)?.body).toEqual({ attempt: 2 })
    expect(releasedAt).toHaveLength(2)
  })

  it('exits inside Cloud Run\'s ten seconds when the stage and the release both hang', async () => {
    releaseDelayMs = null
    const exit = execution('1XX00XX999', { SCRAPE_KIND: 'private_details', SCRAPE_JOB_ID: 'single', SCRAPE_ATTEMPT: '1' })
    await until(loggingIn)
    const stoppedAt = Date.now()
    child!.kill('SIGTERM')
    expect(await exit).toBe(0)
    expect(Date.now() - stoppedAt).toBeLessThan(10_000)
    expect(seen.some(released('single'))).toBe(true)
  })

  it('refuses to start without an identity', async () => {
    expect(await start({ WORKER_AUTH_MODE: '' })).toBe(1)
    expect(output).toContain('No worker identity')
    expect(seen).toEqual([])
  })
})
