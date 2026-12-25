import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { runScraper } from '../src/index.js'
import type { RunOptions } from '../src/index.js'
import { executables } from './conformance.js'

const manifestDir = fileURLToPath(new URL('./fixtures/misbehave', import.meta.url))

const run = (mode: string, extra: Partial<RunOptions> = {}) =>
  runScraper({ manifestDir, credentials: { mode }, executables, graceMs: 300, ...extra })

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const gone = async (pids: number[]): Promise<void> => {
  await expect.poll(() => pids.filter(alive), { timeout: 5000 }).toEqual([])
}

describe('a scraper that fails', () => {
  it('reports a crash with the exit code', async () => {
    await expect(run('crash')).resolves.toEqual({ status: 'failed', reason: 'crashed', exitCode: 7 })
  })

  it('treats a clean exit without a result as a crash', async () => {
    await expect(run('silent')).resolves.toEqual({ status: 'failed', reason: 'crashed', exitCode: 0 })
  })

  it('reports a program that cannot be started', async () => {
    await expect(run('crash', { executables: { node: 'no-such-program-anywhere' } })).resolves.toEqual({
      status: 'failed',
      reason: 'spawn_failed',
    })
  })

  it('refuses an oversized line before its newline', async () => {
    await expect(run('oversized', { maxLineBytes: 1024 })).resolves.toEqual({ status: 'failed', reason: 'limit_exceeded' })
  })

  it('refuses too much output in total', async () => {
    await expect(run('chatty', { maxTotalBytes: 1024 })).resolves.toEqual({ status: 'failed', reason: 'limit_exceeded' })
  })

  it.each(['malformed', 'badfield'])('fails the run on a %s message', async (mode) => {
    await expect(run(mode)).resolves.toEqual({ status: 'failed', reason: 'malformed_message' })
  })

  it('refuses a second code request while one is open', async () => {
    await expect(run('twocodes', { onCodeRequest: () => new Promise(() => {}) })).resolves.toEqual({
      status: 'failed',
      reason: 'protocol_error',
    })
  })
})

describe('the security code', () => {
  it.each<[string, Partial<RunOptions>]>([
    ['nobody can be asked', {}],
    ['the question is refused', { onCodeRequest: () => Promise.reject(new Error('closed')) }],
    ['the callback throws', { onCodeRequest: () => { throw new Error('broken') } }],
    ['the answer is empty', { onCodeRequest: async () => '  ' }],
    ['nobody answers in time', { onCodeRequest: () => new Promise(() => {}), codeTimeoutMs: 100 }],
  ])('ends the run when %s', async (_name, extra) => {
    await expect(run('twocodes', extra)).resolves.toMatchObject({ status: 'failed' })
  })
})

describe('results', () => {
  it('ignores an unknown message type', async () => {
    await expect(run('unknown')).resolves.toEqual({ status: 'completed', result: { schema_version: 1, errors: [] }, uploads: [] })
  })

  it('drops an invalid data set, says so without quoting it, and keeps the rest', async () => {
    const outcome = await run('invalidset')
    expect(outcome).toMatchObject({ status: 'completed', uploads: [], result: { other: 1 } })
    if (outcome.status !== 'completed') return
    expect(outcome.result).not.toHaveProperty('academics')
    expect(outcome.result.errors).toEqual([{ stage: 'academics', code: 'invalid_data', message: expect.any(String) }])
    expect(JSON.stringify(outcome.result.errors)).not.toContain('secret')
  })

  it('keeps the valid set beside an invalid one', async () => {
    await expect(run('halfvalid')).resolves.toMatchObject({
      status: 'completed',
      uploads: ['academics'],
      result: { academics: { courses: [] }, errors: [{ stage: 'academic_history', code: 'invalid_data' }] },
    })
  })

  it('gives the scraper an allowlisted environment and no credential in its arguments', async () => {
    process.env.SCRAPER_HOST_TEST_SECRET = 'must-not-pass'
    try {
      const diagnostics: Buffer[] = []
      const outcome = await run('environment', { env: { EXTRA: '1' }, onDiagnostics: (chunk) => diagnostics.push(chunk) })
      expect(outcome.status).toBe('completed')
      if (outcome.status !== 'completed') return
      const seen = outcome.result.seen as { env: string[]; argv: string[] }
      expect(seen.env).toContain('EXTRA')
      expect(seen.env).not.toContain('SCRAPER_HOST_TEST_SECRET')
      expect(seen.argv).toEqual([])
      expect(Buffer.concat(diagnostics).toString()).toContain('diagnostic noise')
    } finally {
      delete process.env.SCRAPER_HOST_TEST_SECRET
    }
  })
})

describe('stopping a scraper that will not stop', () => {
  const stubborn = async (extra: (abort: AbortController) => Partial<RunOptions>) => {
    const abort = new AbortController()
    const pids: number[] = []
    const options = extra(abort)
    const outcome = await run('stubborn', {
      ...options,
      signal: abort.signal,
      onProgress: ({ done, total }) => {
        pids.push(done, total)
        if (pids.length === 4 && !options.timeoutMs) abort.abort()
      },
    })
    expect(pids).toHaveLength(4)
    await gone(pids)
    return outcome
  }

  it('kills the whole process tree when cancelled', async () => {
    await expect(stubborn(() => ({}))).resolves.toEqual({ status: 'failed', reason: 'cancelled' })
  })

  it('kills the whole process tree when the run times out', async () => {
    await expect(stubborn(() => ({ timeoutMs: 3000 }))).resolves.toEqual({ status: 'failed', reason: 'timeout' })
  })

  it('does not start when already cancelled', async () => {
    await expect(run('crash', { signal: AbortSignal.abort() })).resolves.toEqual({ status: 'failed', reason: 'cancelled' })
  })
})

describe('caller mistakes', () => {
  it('names the missing credential or unknown stage, never a value', async () => {
    await expect(runScraper({ manifestDir, credentials: {} })).rejects.toThrow('"mode"')
    await expect(run('crash', { stages: ['coe'] })).rejects.toThrow('"coe"')
  })
})
