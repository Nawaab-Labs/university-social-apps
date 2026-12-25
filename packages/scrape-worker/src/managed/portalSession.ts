/**
 * The msrit-scraper session the stages work on, with our security code relay
 * and login lock around it. The library starts Chrome with its own settings.
 */
import msrit, { type Session } from 'msrit-scraper'
import { asPortalError, PortalAuthError } from 'msrit-scraper/errors'
import type { Env } from './credentials.js'
import { installLoginLock, lockSettings } from './loginLock.js'
import type { PortalSessionOptions, WithPortalSession } from './stages/shared.js'
import type { StageSignal } from './types.js'

export type PortalSession = Session & {
  close(): Promise<void>
  rateLimited?: boolean
}
interface Bindable { bind(session: unknown): unknown }

/** Nothing is sent to the portal until the caller's first read. */
export async function openPortalSession({ usn, dob, secondFactor, log }: PortalSessionOptions): Promise<PortalSession> {
  let credentials: unknown
  try {
    credentials = msrit.validateCredentials({ usn, dob, secondFactor })
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    // Details the portal could never accept are a rejection, not an outage.
    throw new PortalAuthError('Login failed: the saved details are not in a form the portal accepts.')
  }
  const session = (await msrit.createSession({ credentials, log })) as unknown as { raw: PortalSession }
  return session.raw
}

/** Opens a session, runs `fn`, and closes what it opened. A shared session is its owner's to close. */
export function createWithPortalSession({ env, emit, open = openPortalSession }: {
  env: Env
  emit: (signal: StageSignal) => void
  open?: typeof openPortalSession
}): WithPortalSession {
  return async (options, fn) => {
    const shared = options.sharedSession as PortalSession | undefined
    const session = shared ?? (await open(options))
    // The stage running now answers for the code, not whichever stage made the session.
    ;(options.securityCodeRelay as Bindable | undefined)?.bind(session)
    if (!shared) {
      installLoginLock(session, options.usn, lockSettings(env), options.log, {
        emit,
        heartbeat: options.waitHeartbeat as (() => unknown) | undefined,
      })
    }
    try {
      const result = await fn(session)
      return { result, rateLimited: Boolean(session.rateLimited) }
    } catch (error) {
      // A job that failed because the portal was limiting it must still say so.
      if (session.rateLimited) (error as { rateLimited?: boolean }).rateLimited = true
      throw asPortalError(error)
    } finally {
      if (!shared) await session.close().catch(() => {})
    }
  }
}
