import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ApiError, createWorkerApi } from '../src/managed/api.js'
import { createCredentials } from '../src/managed/credentials.js'
import { createLog } from '../src/log.js'

const base = { WORKER_API_BASE: 'https://server.invalid', WORKER_API_KEY: 'fixture-key' }

function recorder(status = 200, body: unknown = {}) {
  const requests: { url: string; init: RequestInit }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    requests.push({ url, init })
    return status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
  return { requests, fetchImpl }
}

describe('worker identity', () => {
  it('refuses to start without one, or with an unknown or incomplete mode', () => {
    expect(() => createCredentials({})).toThrow(/No worker identity/)
    expect(() => createCredentials({ WORKER_API_KEY: ' ' })).toThrow(/No worker identity/)
    expect(() => createCredentials({ WORKER_AUTH_MODE: 'oidc', WORKER_API_KEY: 'secret-value' })).toThrow(/not recognised/)
    expect(() => createCredentials({ WORKER_AUTH_MODE: 'oidc-file' })).toThrow(/WORKER_IDENTITY_TOKEN_FILE/)
    expect(() => createCredentials({ WORKER_AUTH_MODE: 'identity-token' })).toThrow(/WORKER_JOB_AUDIENCE/)
  })

  it('reads the projected token again after it rotates, and keeps the Access headers', async () => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), 'oidc-')), 'token')
    await writeFile(file, 'first\n')
    const credentials = createCredentials({ WORKER_AUTH_MODE: 'oidc-file', WORKER_IDENTITY_TOKEN_FILE: file, CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: 'secret' })
    expect(await credentials.headers()).toEqual({ Authorization: 'Bearer first', 'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': 'secret' })
    await writeFile(file, 'second\n')
    expect((await credentials.headers()).Authorization).toBe('Bearer second')
  })

  it('caches the metadata token until it is near expiry, and fetches once for a burst', async () => {
    let now = 1_000_000
    let fetched = 0
    const token = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`
    const fetchImpl = (async () => new Response(token(now / 1000 + 3600 + fetched++))) as unknown as typeof fetch
    const credentials = createCredentials({ WORKER_AUTH_MODE: 'identity-token', WORKER_JOB_AUDIENCE: 'aud' }, { fetchImpl, now: () => now })
    await Promise.all([credentials.headers(), credentials.headers()])
    await credentials.headers()
    expect(fetched).toBe(1)
    now += 56 * 60_000
    await credentials.headers()
    expect(fetched).toBe(2)
  })
})

describe('worker api', () => {
  it('needs a server origin', () => {
    expect(() => createWorkerApi({ env: { WORKER_API_KEY: 'k' } })).toThrow(/WORKER_API_BASE/)
  })

  it('releases with the attempt, and treats a server without the route, or a lost lease, as not released', async () => {
    const ok = recorder()
    expect(await createWorkerApi({ env: base, fetchImpl: ok.fetchImpl }).releasePipelineJob('a::b', 2)).toBe(true)
    expect(ok.requests[0]!.url).toBe('https://server.invalid/api/worker/pipeline/jobs/a%3A%3Ab/release')
    expect(ok.requests[0]!.init.body).toBe('{"attempt":2}')
    expect(ok.requests[0]!.init.redirect).toBe('error')
    for (const status of [404, 409, 204]) {
      expect(await createWorkerApi({ env: base, fetchImpl: recorder(status).fetchImpl }).releasePipelineJob('j', 1)).toBe(false)
    }
  })

  it('answers null stats from a server without shared limits, and a null claim for 204', async () => {
    expect(await createWorkerApi({ env: base, fetchImpl: recorder(404).fetchImpl }).getPipelineStats()).toBeNull()
    expect(await createWorkerApi({ env: base, fetchImpl: recorder(204).fetchImpl }).claimPipelineJob('w')).toBeNull()
  })

  it('keeps the status on errors and repeats neither identifiers nor the reply', async () => {
    const api = createWorkerApi({ env: base, fetchImpl: recorder(403, { code: 'IDENTITY_MISMATCH', echo: 'SECRET' }).fetchImpl })
    const error = await api.getTimetableMeta('1XX00XX000').catch((caught: ApiError) => caught)
    expect(error).toMatchObject({ status: 403, message: 'worker API GET /timetable failed (HTTP 403 IDENTITY_MISMATCH)' })
    const patch = await api.updatePipelineJob('1XX00XX000::timetable', {}).catch((caught: ApiError) => caught)
    expect((patch as ApiError).message).not.toContain('1XX00XX000')
  })

  it('doubles the timeout for a batch', async () => {
    const api = createWorkerApi({ env: { ...base, WORKER_API_TIMEOUT_MS: '40' }, fetchImpl: (async (_: string, init: RequestInit) => new Promise((_resolve, reject) => { init.signal!.addEventListener('abort', () => reject(init.signal!.reason)) })) as unknown as typeof fetch })
    // AbortSignal.timeout does not keep the process alive on its own.
    const keep = setInterval(() => {}, 10)
    await expect(api.postResults({})).rejects.toThrow('after 40 ms')
    await expect(api.postResultsBatch({})).rejects.toThrow('after 80 ms')
    clearInterval(keep)
  })
})

describe('log', () => {
  it('removes known values whatever their case, and stays on one line', () => {
    const lines: string[] = []
    createLog('t', ['1XX00XX000', '12'], (line) => lines.push(line))('ERROR', 'failed for 1xx00xx000\nand 1XX00XX000 (12)')
    expect(lines[0]).toContain('failed for [redacted] and [redacted] (12)')
  })
})
