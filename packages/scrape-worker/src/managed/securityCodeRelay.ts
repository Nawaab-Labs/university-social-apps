/**
 * The portal's login security code relay, worker side (portal-security-code.md
 * SC-02, SC-04, SC-06, SC-08).
 *
 * msrit-scraper finds the code image on the login form and types the code it
 * gets back from an `onSecurityCode` callback. This is that callback for our
 * pipeline: it posts the image to the server as a challenge, waits for the
 * student's answer, and reports how the portal took it.
 *
 * The image and the code are never logged; lines carry the challenge id and a
 * status only.
 *
 * A relay belongs to one stage run. It is handed to the stage runner, which
 * binds it to that run's portal session; nothing here is process-wide.
 */
import { PortalSecurityCodeError } from 'msrit-scraper/errors'
import { errorText } from '../log.js'
import type { Reply } from './api.js'
import type { Env } from './credentials.js'
import type { Log, StageSignal } from './types.js'

// SC-06 defaults. `heartbeatMs` is how often a waiting stage reports to the
// server; the lease and status stall checks need one at least every 60 s.
const DEFAULTS: SecurityCodeConfig = { waitMs: 10_000, maxAttempts: 3, pollMs: 3000, heartbeatMs: 30_000, createRetryDelaysMs: [1000, 3000] }
// A poll that fails this many times in a row means the relay is gone, not busy.
const MAX_CONSECUTIVE_POLL_FAILURES = 5

export interface SecurityCodeConfig {
  waitMs: number
  maxAttempts: number
  pollMs: number
  heartbeatMs: number
  createRetryDelaysMs: number[]
}

/** The three server calls the relay needs. */
export interface SecurityCodeApi {
  createSecurityCodeChallenge: (body: Record<string, unknown>) => Promise<Reply>
  getSecurityCodeChallenge: (challengeId: string) => Promise<Reply>
  postSecurityCodeOutcome: (challengeId: string, outcome: string) => Promise<unknown>
}

export interface SecurityCodeRelayOptions {
  /** Where the SC-06 settings come from. */
  env: Env
  api: SecurityCodeApi
  jobId: string
  jobSource?: 'pipeline' | 'legacy'
  jobKind?: string | undefined
  /** The pipeline job's `attempts` from the claim. */
  jobAttempt?: number | undefined
  /** Called when a wait starts and at least every `heartbeatMs` while it lasts; keeps the job's lease and status fresh. */
  onWaiting?: () => Promise<unknown>
  /** Called when a wait ends. */
  onResume?: () => Promise<unknown>
  /** Overrides for what `env` gives. */
  config?: Partial<SecurityCodeConfig>
  emit?: (signal: StageSignal) => void
  sleep?: (ms: number) => Promise<void>
}

export interface SecurityCodeRequest {
  /** Base64 image of the code. */
  image: string
  mime: string
  attempt: number
  log?: Log | undefined
}

/** What a library session exposes for the relay to hook into. */
export interface BindableSession {
  onSecurityCode?: unknown
  onSecurityCodeOutcome?: unknown
  securityCode?: object | undefined
}

export interface SecurityCodeRelay {
  readonly api: SecurityCodeApi
  readonly jobId: string
  readonly jobSource: 'pipeline' | 'legacy'
  readonly jobKind: string | undefined
  readonly jobAttempt: number | undefined
  readonly config: SecurityCodeConfig
  readonly onWaiting: () => Promise<unknown>
  readonly onResume: () => Promise<unknown>
  readonly emit: (signal: StageSignal) => void
  readonly sleep: (ms: number) => Promise<void>
  /** Resolves with the student's code; throws `timeout` when the wait runs out. */
  readonly onSecurityCode: (request: SecurityCodeRequest) => Promise<string>
  readonly onSecurityCodeOutcome: (report: { outcome: string; log?: Log | undefined }) => Promise<void>
  /** Hands this relay to a library session for its next logins. */
  readonly bind: <S extends BindableSession>(session: S) => S
}

interface State {
  relay: Omit<SecurityCodeRelay, 'onSecurityCode' | 'onSecurityCodeOutcome' | 'bind'>
  log: Log
  challengeId: string | null
  /** True from the moment a challenge exists until an outcome has been reported for it. */
  open: boolean
}

const positive = (value: unknown, fallback: number): number => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

const statusOf = (err: unknown): number | undefined => (err as { status?: number } | null | undefined)?.status

/** Reads the SC-06 worker environment; anything unset or not a positive number falls back to its default. */
export function readSecurityCodeConfig(env: Env): SecurityCodeConfig {
  return {
    waitMs: positive(env.PORTAL_SECURITY_CODE_WAIT_MS, DEFAULTS.waitMs),
    maxAttempts: Math.floor(positive(env.PORTAL_SECURITY_CODE_MAX_ATTEMPTS, DEFAULTS.maxAttempts)),
    pollMs: positive(env.PORTAL_SECURITY_CODE_POLL_MS, DEFAULTS.pollMs),
    heartbeatMs: DEFAULTS.heartbeatMs,
    createRetryDelaysMs: [...DEFAULTS.createRetryDelaysMs],
  }
}

/** Best effort: a failed outcome report must never hide the real failure. */
async function reportOutcome(state: State, outcome: string): Promise<void> {
  if (!state.open || state.challengeId === null) return
  state.open = false
  try {
    await state.relay.api.postSecurityCodeOutcome(state.challengeId, outcome)
  } catch (err) {
    state.log('WARN', `Could not report security code ${outcome} for challenge ${state.challengeId}: ${errorText(err)}`)
  }
}

/** A failure worth another try: the server or the network blipped (5xx, timeout, connection error, 408, 429). */
function isTransient(err: unknown): boolean {
  const status = statusOf(err)
  return status === undefined || status >= 500 || status === 408 || status === 429
}

/**
 * Creates the challenge. Only a 403 (the flag is off) fails the job at once as `no_provider`.
 * A 5xx, timeout or network error is tried again after a short backoff (a deploy blip must not
 * fail a student's job) and only then becomes `no_provider`. A 400 or 413 is a plain error:
 * the app is fine, our request was not. Nothing is ever submitted to the portal without a code.
 */
async function createChallenge(state: State, image: { image_b64: string; image_mime: string }, attempt: number): Promise<Reply> {
  const r = state.relay
  const delays = r.config.createRetryDelaysMs
  const body: Record<string, unknown> = {
    job_id: r.jobId,
    job_source: r.jobSource,
    attempt,
    max_attempts: r.config.maxAttempts,
    wait_seconds: Math.round(r.config.waitMs / 1000),
    image_b64: image.image_b64,
    image_mime: image.image_mime,
    ...(r.jobAttempt !== undefined ? { job_attempt: r.jobAttempt } : {}),
  }
  for (let tries = 0; ; tries++) {
    try {
      const created = await r.api.createSecurityCodeChallenge(body)
      if (!created?.challenge_id) throw new Error('the server returned no challenge id')
      return created
    } catch (err) {
      const status = statusOf(err)
      // 409: another run owns the job now. The caller's lease handling deals with it.
      if (status === 409) throw err
      // 404: the job is gone or finished. Not a relay problem, and worth the normal retry rules.
      if (status === 404) throw new Error(`Security code relay: the job is no longer active (${errorText(err)})`, { cause: err })
      if (status === 403) {
        state.log('ERROR', 'Security code relay is turned off on the server; failing the job without retrying into the portal.')
        throw new PortalSecurityCodeError('no_provider')
      }
      // 400, 413 and the like: a bad request, not a missing relay.
      if (!isTransient(err)) throw new Error(`Security code relay rejected the challenge (HTTP ${status}): ${errorText(err)}`, { cause: err })
      const delay = delays[tries]
      if (delay === undefined) {
        state.log('ERROR', `Security code relay unavailable (${errorText(err)}); failing the job without retrying into the portal.`)
        throw new PortalSecurityCodeError('no_provider')
      }
      state.log('WARN', `Security code relay did not answer (${errorText(err)}); trying again in ${delay} ms`)
      await r.sleep(delay)
    }
  }
}

/** Waits for an answer. Resolves with the code; throws `timeout` when the wait runs out. */
async function awaitCode(state: State, challenge: Reply): Promise<string> {
  const r = state.relay
  const { config } = r
  const challengeId = state.challengeId as string
  const parsed = Date.parse(challenge.expires_at)
  const deadline = Number.isFinite(parsed) ? parsed : Date.now() + config.waitMs
  r.emit('awaiting_code')
  state.log('INFO', `Waiting for the student's security code (challenge ${challengeId}, up to ${Math.round(Math.max(0, deadline - Date.now()) / 1000)}s)`)
  const beat = async (): Promise<void> => {
    try {
      await r.onWaiting()
    } catch (err) {
      state.log('WARN', `Waiting update failed: ${errorText(err)}`)
    }
  }
  try {
    await beat()
    let lastBeat = Date.now()
    let failures = 0
    for (;;) {
      let reply: Reply = null
      try {
        reply = await r.api.getSecurityCodeChallenge(challengeId)
        failures = 0
      } catch (err) {
        if (statusOf(err) === 409) throw err
        if (++failures >= MAX_CONSECUTIVE_POLL_FAILURES) {
          state.log('ERROR', `Security code relay stopped answering (${errorText(err)}); failing the job.`)
          throw new PortalSecurityCodeError('no_provider')
        }
        state.log('WARN', `Security code poll failed (${errorText(err)}); will retry`)
      }
      const status = reply?.status
      if (status === 'answered' && typeof reply.code === 'string' && reply.code) return reply.code
      if (status === 'expired') {
        state.open = false // the server already ended it
        throw new PortalSecurityCodeError('timeout')
      }
      if (status === 'cancelled') {
        state.open = false
        throw new Error('The security code request was cancelled by the server (the job ended or a newer request replaced it).')
      }
      // The server hands a code out once (SC-07). `submitted` with no code means an earlier
      // read was answered but its reply never arrived: the code is gone, so end this attempt
      // as an ordinary retryable failure instead of waiting out the deadline.
      if (status === 'submitted') {
        throw new Error('The security code was handed to this worker but the reply was lost; retrying the job.')
      }
      if (Date.now() >= deadline) {
        await reportOutcome(state, 'expired')
        throw new PortalSecurityCodeError('timeout')
      }
      if (Date.now() - lastBeat >= config.heartbeatMs) {
        await beat()
        lastBeat = Date.now()
      }
      await r.sleep(Math.max(1, Math.min(config.pollMs, deadline - Date.now())))
    }
  } finally {
    r.emit('code_done')
    try {
      await r.onResume()
    } catch { /* the wait is over either way */ }
  }
}

/** Makes the relay for one stage run. */
export function createSecurityCodeRelay(opts: SecurityCodeRelayOptions): SecurityCodeRelay {
  const resolved = {
    api: opts.api,
    jobId: opts.jobId,
    jobSource: opts.jobSource ?? 'pipeline',
    jobKind: opts.jobKind,
    jobAttempt: opts.jobAttempt,
    onWaiting: opts.onWaiting ?? (async () => {}),
    onResume: opts.onResume ?? (async () => {}),
    emit: opts.emit ?? (() => {}),
    sleep: opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    config: { ...readSecurityCodeConfig(opts.env), ...opts.config },
  }
  const state: State = { relay: resolved, log: () => {}, challengeId: null, open: false }

  const onSecurityCode = async ({ image, mime, attempt, log }: SecurityCodeRequest): Promise<string> => {
    state.log = log ?? state.log
    const challenge = await createChallenge(state, { image_b64: image, image_mime: mime }, attempt)
    state.challengeId = challenge.challenge_id
    state.open = true
    return awaitCode(state, challenge)
  }
  const onSecurityCodeOutcome = async ({ outcome, log }: { outcome: string; log?: Log | undefined }): Promise<void> => {
    state.log = log ?? state.log
    await reportOutcome(state, outcome)
  }
  const bind = <S extends BindableSession>(session: S): S => {
    const target: BindableSession = session
    target.onSecurityCode = onSecurityCode
    target.onSecurityCodeOutcome = onSecurityCodeOutcome
    target.securityCode = { ...target.securityCode, maxAttempts: resolved.config.maxAttempts }
    return session
  }
  return { ...resolved, onSecurityCode, onSecurityCodeOutcome, bind }
}
