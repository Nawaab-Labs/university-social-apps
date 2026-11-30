import type { AccountState, ActionResult } from '../../shared/ipc'
import { googleAvailable, signInWithGoogle, type GoogleClient } from '../google/signIn'
import { logoutSession, type ClientPlatform, type FetchLike } from './api'
import type { SessionStore, StoredSession } from './sessionStore'

/**
 * The student's Better University sign-in (DS-04): start it, cancel it, end
 * it, say who is signed in. Holds the one sign-in in progress; the token lives
 * in the encrypted `SessionStore` and goes nowhere but the server.
 */

export interface AccountDeps {
  google: GoogleClient
  fetch: FetchLike
  openUrl(url: string): Promise<void>
  sessions: Pick<SessionStore, 'save' | 'load' | 'clear' | 'user'>
  cipher: { isAvailable(): Promise<boolean> }
  appVersion: string
  platform?: ClientPlatform | null
  /** The state changed; tell the window. */
  onChange(): void
  signInTimeoutMs?: number
  /** How long to wait for the server when signing out. */
  logoutTimeoutMs?: number
}

type Failure = Extract<ActionResult, { ok: false }>

const fail = (error: Failure['error'], message: string): Failure => ({ ok: false, error, message })

export class AccountController {
  private attempt: AbortController | null = null
  private signingOut = false

  constructor(private readonly deps: AccountDeps) {}

  get available(): boolean {
    return googleAvailable(this.deps.google)
  }

  get signingIn(): boolean {
    return this.attempt !== null
  }

  async state(sending: boolean): Promise<AccountState> {
    return {
      available: this.available,
      user: await this.deps.sessions.user(),
      busy: this.attempt ? 'signing_in' : sending ? 'sending' : null,
    }
  }

  /** The token to send with a request, or null when signed out. Never leaves the main process. */
  async token(): Promise<string | null> {
    return (await this.deps.sessions.load())?.token ?? null
  }

  async signIn(): Promise<ActionResult> {
    if (!this.available) return fail('sign_in_unavailable', 'Sign-in is not available in this build of the app.')
    if (this.attempt) return fail('sign_in_busy', 'Sign-in is already open in your browser. Finish it there, or cancel it here.')
    if (this.signingOut) return fail('sign_in_busy', 'Signing out. Try again in a moment.')
    // Claimed before the first await, so a second click cannot open a second listener and browser tab.
    const attempt = new AbortController()
    this.attempt = attempt
    this.deps.onChange()
    try {
      if (!(await this.deps.cipher.isAvailable())) {
        return fail('secure_storage_unavailable', 'This computer has no keychain to keep your sign-in safely.')
      }
      const result = await signInWithGoogle(
        {
          google: this.deps.google,
          fetch: this.deps.fetch,
          openUrl: this.deps.openUrl,
          appVersion: this.deps.appVersion,
          platform: this.deps.platform,
          timeoutMs: this.deps.signInTimeoutMs,
        },
        attempt.signal,
      )
      if (!result.ok) return result
      const session: StoredSession = { token: result.token, expiresAt: result.expiresAt, email: result.email }
      await this.deps.sessions.save(session)
      return { ok: true }
    } catch (error) {
      console.error('sign-in failed:', error instanceof Error ? error.name : 'unknown')
      return fail('failed', 'Sign-in did not work. Try again.')
    } finally {
      // Only this call's own claim: never someone else's.
      if (this.attempt === attempt) this.attempt = null
      this.deps.onChange()
    }
  }

  cancelSignIn(): ActionResult {
    if (!this.attempt) return fail('not_running', 'No sign-in is open.')
    this.attempt.abort()
    return { ok: true }
  }

  /**
   * Ends the session. It is removed from this computer whatever happens; the
   * server is told as well when it can be reached, so the token stops working
   * there too. If it cannot be reached the token still expires by itself.
   */
  async signOut(): Promise<ActionResult<{ serverNotified: boolean }>> {
    if (this.attempt) return fail('sign_in_busy', 'Sign-in is open. Cancel it first.')
    this.signingOut = true
    try {
      const session = await this.deps.sessions.load().catch(() => null)
      let serverNotified = session === null
      if (session) {
        try {
          const answer = await logoutSession(this.deps.fetch, { token: session.token, appVersion: this.deps.appVersion, timeoutMs: this.deps.logoutTimeoutMs ?? 8000 })
          serverNotified = answer.status === 204
        } catch {
          serverNotified = false
        }
      }
      await this.deps.sessions.clear()
      this.deps.onChange()
      return { ok: true, serverNotified }
    } finally {
      this.signingOut = false
    }
  }

  /** The server turned the session down: forget it here too, so the window offers "Sign in" again. */
  async sessionEnded(): Promise<void> {
    await this.deps.sessions.clear()
    this.deps.onChange()
  }
}
