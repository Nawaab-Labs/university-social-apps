/**
 * The worker relays the portal's login security code challenge to the student
 * (portal-security-code.md SC-04, SC-06, SC-08). The server is an in-memory
 * stand-in for the three SC-07 routes; the library's side is driven by calling
 * the relay's callbacks the way the library does.
 */
import { PortalSecurityCodeError } from 'msrit-scraper/errors'
import { describe, expect, it } from 'vitest'
import type { Reply } from '../src/managed/api.js'
import {
  createSecurityCodeRelay,
  readSecurityCodeConfig,
  type BindableSession,
  type SecurityCodeApi,
  type SecurityCodeRelay,
  type SecurityCodeRelayOptions,
} from '../src/managed/securityCodeRelay.js'
import type { Log, StageSignal } from '../src/managed/types.js'

const ANSWER = 'AB12C'
const IMAGE_A = Buffer.from('fixture-security-code-image-A').toString('base64')
const IMAGE_B = Buffer.from('fixture-security-code-image-B').toString('base64')
const JOB_ID = 'FIXTURE::manual_refresh'

interface FakeServer {
  api: SecurityCodeApi
  created: Record<string, unknown>[]
  polled: string[]
  outcomes: { id: string; outcome: string }[]
  ids: string[]
  pollIndex: number
}

type Polls = Reply[] | ((id: string, server: FakeServer) => Reply[])

const withStatus = (message: string, status: number): Error => Object.assign(new Error(message), { status })

/** `polls` supplies each poll's reply, in order (the last repeats). */
function fakeServer({ polls = [{ status: 'pending' }, { status: 'answered', code: ANSWER }], createError = null, expiresInMs = 60_000, pollError = null }: {
  polls?: Polls
  createError?: unknown
  expiresInMs?: number
  pollError?: unknown
} = {}): FakeServer {
  let n = 0
  const server: FakeServer = {
    created: [],
    polled: [],
    outcomes: [],
    ids: [],
    pollIndex: 0,
    api: {
      createSecurityCodeChallenge: async (body) => {
        if (createError) throw createError
        server.created.push(body)
        const id = `challenge-${++n}`
        server.ids.push(id)
        server.pollIndex = 0
        return { challenge_id: id, expires_at: new Date(Date.now() + expiresInMs).toISOString() }
      },
      getSecurityCodeChallenge: async (id) => {
        server.polled.push(id)
        if (pollError) throw pollError
        const list = typeof polls === 'function' ? polls(id, server) : polls
        return list[Math.min(server.pollIndex++, list.length - 1)]
      },
      postSecurityCodeOutcome: async (id, outcome) => {
        server.outcomes.push({ id, outcome })
        return { status: outcome }
      },
    },
  }
  return server
}

function setup(server: FakeServer, extra: Partial<SecurityCodeRelayOptions> = {}) {
  const emitted: StageSignal[] = []
  const waiting: number[] = []
  const logs: [string, string][] = []
  const log: Log = (level, message) => { logs.push([level, message]) }
  const relay: SecurityCodeRelay = createSecurityCodeRelay({
    env: {},
    api: server.api,
    jobId: JOB_ID,
    jobSource: 'pipeline',
    jobKind: 'manual_refresh',
    jobAttempt: 2,
    emit: (signal) => { emitted.push(signal) },
    onWaiting: async () => { waiting.push(Date.now()) },
    config: { pollMs: 10, waitMs: 5000, heartbeatMs: 40, maxAttempts: 3, createRetryDelaysMs: [5, 5] },
    ...extra,
  })
  const ask = (attempt = 1, image = IMAGE_A): Promise<string> => relay.onSecurityCode({ image, mime: 'image/jpeg', attempt, log })
  return { relay, emitted, waiting, logs, log, ask }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected the promise to reject')
}

// A student's fixed answers, in order; anything past the list repeats the last.
function answers(...codes: string[]): (id: string, server: FakeServer) => Reply[] {
  return (id, server) => {
    const attempt = server.ids.indexOf(id)
    return [{ status: 'pending' }, { status: 'answered', code: codes[Math.min(attempt, codes.length - 1)] }]
  }
}

describe('security code relay', () => {
  it('accepted first try: the image goes out, the answer comes back, the outcome is accepted', async () => {
    const server = fakeServer()
    const { relay, emitted, logs, ask } = setup(server)
    expect(await ask()).toBe(ANSWER)
    await relay.onSecurityCodeOutcome({ outcome: 'accepted' })

    expect(server.created).toEqual([{
      job_id: JOB_ID, job_source: 'pipeline', attempt: 1, max_attempts: 3,
      wait_seconds: 5, image_b64: IMAGE_A, image_mime: 'image/jpeg', job_attempt: 2,
    }])
    expect(server.outcomes).toEqual([{ id: 'challenge-1', outcome: 'accepted' }])
    expect(emitted).toEqual(['awaiting_code', 'code_done'])
    expect(server.polled.length).toBeGreaterThanOrEqual(2)
    const all = JSON.stringify(logs)
    expect(all).not.toContain(ANSWER)
    expect(all).not.toContain(IMAGE_A)
  })

  it('an outcome is reported once per challenge', async () => {
    const server = fakeServer()
    const { relay, ask } = setup(server)
    await ask()
    await relay.onSecurityCodeOutcome({ outcome: 'accepted' })
    await relay.onSecurityCodeOutcome({ outcome: 'rejected' })
    expect(server.outcomes).toEqual([{ id: 'challenge-1', outcome: 'accepted' }])
  })

  it('a failed outcome report is logged and never thrown', async () => {
    const server = fakeServer()
    server.api.postSecurityCodeOutcome = async () => { throw new Error('offline') }
    const { relay, logs, ask } = setup(server)
    await ask()
    await relay.onSecurityCodeOutcome({ outcome: 'accepted' })
    expect(logs.some(([level, message]) => level === 'WARN' && /Could not report security code accepted/.test(message))).toBe(true)
  })

  it('rejected then accepted: a new image, and the second challenge is attempt 2', async () => {
    const server = fakeServer({ polls: answers('WRONG', ANSWER) })
    const { relay, emitted, ask } = setup(server)

    expect(await ask(1, IMAGE_A)).toBe('WRONG')
    await relay.onSecurityCodeOutcome({ outcome: 'rejected' })
    expect(await ask(2, IMAGE_B)).toBe(ANSWER)
    await relay.onSecurityCodeOutcome({ outcome: 'accepted' })

    expect(server.created.map((c) => c.image_b64)).toEqual([IMAGE_A, IMAGE_B])
    expect(server.created.map((c) => c.attempt)).toEqual([1, 2])
    expect(server.outcomes).toEqual([{ id: 'challenge-1', outcome: 'rejected' }, { id: 'challenge-2', outcome: 'accepted' }])
    expect(emitted).toEqual(['awaiting_code', 'code_done', 'awaiting_code', 'code_done'])
  })

  it('timeout: no answer by expires_at reports expired and fails with a timeout', async () => {
    const server = fakeServer({ polls: [{ status: 'pending' }], expiresInMs: 150 })
    const { emitted, ask } = setup(server)
    const error = await rejection(ask())
    expect(error).toBeInstanceOf(PortalSecurityCodeError)
    expect((error as PortalSecurityCodeError).reason).toBe('timeout')
    expect(server.outcomes).toEqual([{ id: 'challenge-1', outcome: 'expired' }])
    expect(server.created).toHaveLength(1)
    expect(emitted).toEqual(['awaiting_code', 'code_done'])
  })

  it('the server saying expired is a timeout too, with no outcome to report', async () => {
    const server = fakeServer({ polls: [{ status: 'pending' }, { status: 'expired' }] })
    const { relay, ask } = setup(server)
    const error = await rejection(ask())
    expect(error).toBeInstanceOf(PortalSecurityCodeError)
    expect((error as PortalSecurityCodeError).reason).toBe('timeout')
    await relay.onSecurityCodeOutcome({ outcome: 'abandoned' })
    expect(server.outcomes).toEqual([])
  })

  it('a cancelled challenge ends the attempt with an ordinary, retryable error', async () => {
    const server = fakeServer({ polls: [{ status: 'cancelled' }] })
    const { relay, ask } = setup(server)
    const error = await rejection(ask())
    expect(error).not.toBeInstanceOf(PortalSecurityCodeError)
    expect((error as Error).message).toMatch(/cancelled/)
    await relay.onSecurityCodeOutcome({ outcome: 'abandoned' })
    expect(server.outcomes).toEqual([])
  })

  it('a code lost in transit (submitted, no code) ends the attempt at once with a retryable error', async () => {
    const server = fakeServer({ polls: [{ status: 'pending' }, { status: 'submitted' }] })
    const { relay, ask } = setup(server)
    const error = await rejection(ask())
    expect(error).not.toBeInstanceOf(PortalSecurityCodeError)
    expect((error as Error).message).toMatch(/reply was lost/)
    await relay.onSecurityCodeOutcome({ outcome: 'abandoned' })
    expect(server.outcomes.map((o) => o.outcome)).toEqual(['abandoned'])
  })

  for (const [name, createError] of [
    ['the flag is off (403)', withStatus('worker API POST failed (HTTP 403)', 403)],
    ['the relay is unreachable', new Error('fetch failed')],
    ['the server errors (500) on every try', withStatus('worker API POST failed (HTTP 500)', 500)],
  ] as const) {
    it(`relay disabled: ${name} fails at once as no_provider, with no waiting signal`, async () => {
      const server = fakeServer({ createError })
      const { emitted, logs, ask } = setup(server)
      const error = await rejection(ask())
      expect(error).toBeInstanceOf(PortalSecurityCodeError)
      expect((error as PortalSecurityCodeError).reason).toBe('no_provider')
      expect(server.polled).toEqual([])
      expect(emitted).toEqual([])
      expect(logs.some(([level, message]) => level === 'ERROR' && /relay (unavailable|is turned off)/.test(message))).toBe(true)
    })
  }

  it('a 503 then a 201 succeeds: a deploy blip does not fail the job', async () => {
    const server = fakeServer()
    const real = server.api.createSecurityCodeChallenge
    let calls = 0
    server.api.createSecurityCodeChallenge = async (body) => {
      if (++calls === 1) throw withStatus('HTTP 503', 503)
      return real(body)
    }
    const { relay, emitted, ask } = setup(server)
    expect(await ask()).toBe(ANSWER)
    await relay.onSecurityCodeOutcome({ outcome: 'accepted' })
    expect(calls).toBe(2)
    expect(server.outcomes.map((o) => o.outcome)).toEqual(['accepted'])
    expect(emitted).toHaveLength(2)
  })

  it('a 503 three times fails as no_provider after exactly three tries', async () => {
    let calls = 0
    const server = fakeServer()
    server.api.createSecurityCodeChallenge = async () => { calls++; throw withStatus('HTTP 503', 503) }
    const { ask } = setup(server)
    const error = await rejection(ask())
    expect((error as PortalSecurityCodeError).reason).toBe('no_provider')
    expect(calls).toBe(3)
  })

  for (const status of [400, 413]) {
    it(`a ${status} on create is a plain error, not the student-facing relay message, and is not retried`, async () => {
      let calls = 0
      const server = fakeServer()
      server.api.createSecurityCodeChallenge = async () => { calls++; throw withStatus(`HTTP ${status}`, status) }
      const { ask } = setup(server)
      const error = await rejection(ask())
      expect(error).not.toBeInstanceOf(PortalSecurityCodeError)
      expect((error as Error).message).toContain(String(status))
      expect(calls).toBe(1)
    })
  }

  it('a 403 on create is not retried', async () => {
    let calls = 0
    const server = fakeServer()
    server.api.createSecurityCodeChallenge = async () => { calls++; throw withStatus('HTTP 403', 403) }
    const { ask } = setup(server)
    const error = await rejection(ask())
    expect((error as PortalSecurityCodeError).reason).toBe('no_provider')
    expect(calls).toBe(1)
  })

  it('a 409 on create (another run owns the job) is passed up untouched for the lease handling', async () => {
    const server = fakeServer({ createError: withStatus('conflict', 409) })
    const { ask } = setup(server)
    const error = await rejection(ask())
    expect((error as { status?: number }).status).toBe(409)
    expect(error).not.toBeInstanceOf(PortalSecurityCodeError)
  })

  it('a relay that stops answering mid-wait fails the job and abandons the challenge', async () => {
    const server = fakeServer({ pollError: new Error('fetch failed') })
    const { relay, emitted, ask } = setup(server)
    const error = await rejection(ask())
    expect(error).toBeInstanceOf(PortalSecurityCodeError)
    expect((error as PortalSecurityCodeError).reason).toBe('no_provider')
    await relay.onSecurityCodeOutcome({ outcome: 'abandoned' })
    expect(server.outcomes).toEqual([{ id: 'challenge-1', outcome: 'abandoned' }])
    expect(emitted).toEqual(['awaiting_code', 'code_done'])
  })

  it('a blip in polling is ridden out', async () => {
    const server = fakeServer({ polls: [{ status: 'pending' }, { status: 'answered', code: ANSWER }] })
    const real = server.api.getSecurityCodeChallenge
    let calls = 0
    server.api.getSecurityCodeChallenge = async (id) => {
      if (++calls === 2) throw new Error('fetch failed')
      return real(id)
    }
    const { relay, ask } = setup(server)
    expect(await ask()).toBe(ANSWER)
    await relay.onSecurityCodeOutcome({ outcome: 'accepted' })
    expect(server.outcomes.map((o) => o.outcome)).toEqual(['accepted'])
  })

  it('while waiting, the stage reports at least every heartbeat, then resumes', async () => {
    let polls = 0
    const server = fakeServer({ polls: () => (++polls < 12 ? [{ status: 'pending' }] : [{ status: 'answered', code: ANSWER }]) })
    const events: [string, number][] = []
    const { ask } = setup(server, {
      onWaiting: async () => { events.push(['waiting', Date.now()]) },
      onResume: async () => { events.push(['resume', Date.now()]) },
      config: { pollMs: 20, waitMs: 5000, heartbeatMs: 60, maxAttempts: 3 },
    })
    await ask()
    const beats = events.filter(([kind]) => kind === 'waiting').map(([, at]) => at)
    expect(beats.length).toBeGreaterThanOrEqual(3)
    for (let i = 1; i < beats.length; i++) expect((beats[i] as number) - (beats[i - 1] as number)).toBeLessThan(400)
    expect(events.at(-1)?.[0]).toBe('resume')
  })

  it('a failing waiting report does not break the wait', async () => {
    const server = fakeServer()
    const { relay, logs, ask } = setup(server, { onWaiting: async () => { throw new Error('PATCH failed') } })
    expect(await ask()).toBe(ANSWER)
    await relay.onSecurityCodeOutcome({ outcome: 'accepted' })
    expect(server.outcomes.map((o) => o.outcome)).toEqual(['accepted'])
    expect(logs.some(([level, message]) => level === 'WARN' && /Waiting update failed/.test(message))).toBe(true)
  })

  it('bind hands the callbacks and the attempt limit to a library session', () => {
    const { relay } = setup(fakeServer())
    const session: BindableSession = { securityCode: { other: true } }
    expect(relay.bind(session)).toBe(session)
    expect(session.onSecurityCode).toBe(relay.onSecurityCode)
    expect(session.onSecurityCodeOutcome).toBe(relay.onSecurityCodeOutcome)
    expect(session.securityCode).toEqual({ other: true, maxAttempts: 3 })
  })

  it('the SC-06 defaults and overrides come from the env passed in', () => {
    expect(readSecurityCodeConfig({})).toEqual({ waitMs: 10000, maxAttempts: 3, pollMs: 3000, heartbeatMs: 30000, createRetryDelaysMs: [1000, 3000] })
    expect(readSecurityCodeConfig({ PORTAL_SECURITY_CODE_WAIT_MS: '120000', PORTAL_SECURITY_CODE_MAX_ATTEMPTS: '5', PORTAL_SECURITY_CODE_POLL_MS: '1000' }))
      .toEqual({ waitMs: 120000, maxAttempts: 5, pollMs: 1000, heartbeatMs: 30000, createRetryDelaysMs: [1000, 3000] })
    expect(readSecurityCodeConfig({ PORTAL_SECURITY_CODE_WAIT_MS: 'soon', PORTAL_SECURITY_CODE_MAX_ATTEMPTS: '0' }).waitMs).toBe(10000)
    expect(readSecurityCodeConfig({ PORTAL_SECURITY_CODE_MAX_ATTEMPTS: '0' }).maxAttempts).toBe(3)
  })

  it('the relay reads its settings from the env it is given', () => {
    const relay = createSecurityCodeRelay({ env: { PORTAL_SECURITY_CODE_MAX_ATTEMPTS: '5' }, api: fakeServer().api, jobId: JOB_ID })
    expect(relay.config.maxAttempts).toBe(5)
    expect(relay.jobSource).toBe('pipeline')
  })
})
