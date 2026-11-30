import type { ActionResult } from '../../shared/ipc'
import { clientPlatform, exchangeSession, NetworkError, type ClientPlatform, type FetchLike } from '../desktop/api'
import { describeSessionFailure, NETWORK_FAILURE } from '../desktop/messages'
import { LoopbackError, startLoopback } from './loopback'
import { createPkce, randomToken } from './pkce'

/**
 * Sign in with the student's college Google account (DS-04): OAuth 2.0 for
 * installed apps. Authorization code with PKCE, on a loopback address, in the
 * student's own browser (never a window of this app), then the ID token goes
 * once to Better University for a push-only session.
 *
 * The client ID and secret are the "Desktop app" client's. Google asks for the
 * secret on the token call, but a desktop app cannot keep one: it is not a
 * secret, and the server holds none. They arrive at build time (see
 * `desktop/.env.example`). Nothing here logs a code, token, secret or answer.
 */

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
/** A hint that narrows Google's account chooser to the college. The server enforces it, not this. */
const COLLEGE_DOMAIN = 'msrit.edu'
/** How long the student has in the browser. */
export const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000

export interface GoogleClient {
  clientId: string
  clientSecret: string
}

export interface SignInDeps {
  google: GoogleClient
  fetch: FetchLike
  /** Opens the address in the system browser. Only ever given our own Google address. */
  openUrl(url: string): Promise<void>
  appVersion: string
  platform?: ClientPlatform | null
  timeoutMs?: number
}

export interface SignedIn {
  token: string
  expiresAt: string
  email: string
}

type Failure = Extract<ActionResult, { ok: false }>
export type SignInResult = ({ ok: true } & SignedIn) | Failure

const fail = (error: Failure['error'], message: string): Failure => ({ ok: false, error, message })

/** Both parts of the client must be there; a build made without them offers no sign-in. */
export function googleAvailable(google: GoogleClient): boolean {
  return google.clientId.trim() !== '' && google.clientSecret.trim() !== ''
}

/** The payload of a JWT, without checking it. We got it straight from Google over TLS; the server verifies it for real. */
export function decodeIdTokenPayload(idToken: string): Record<string, unknown> | null {
  const parts = idToken.split('.')
  if (parts.length !== 3 || !parts[1]) return null
  try {
    const parsed: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function authorizationUrl(input: { clientId: string; redirectUri: string; state: string; nonce: string; challenge: string }): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    scope: 'openid email',
    state: input.state,
    nonce: input.nonce,
    code_challenge: input.challenge,
    code_challenge_method: 'S256',
    hd: COLLEGE_DOMAIN,
    prompt: 'select_account',
  })
  return `${GOOGLE_AUTH_URL}?${params.toString()}`
}

/** Trades the code for Google's ID token. Returns null on any refusal; Google's text is never shown. */
async function exchangeCode(deps: SignInDeps, input: { code: string; verifier: string; redirectUri: string }): Promise<string | null> {
  const body = new URLSearchParams({
    code: input.code,
    client_id: deps.google.clientId,
    client_secret: deps.google.clientSecret,
    code_verifier: input.verifier,
    redirect_uri: input.redirectUri,
    grant_type: 'authorization_code',
  })
  const response = await deps.fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) return null
  const parsed: unknown = await response.json().catch(() => null)
  const idToken = typeof parsed === 'object' && parsed !== null ? (parsed as { id_token?: unknown }).id_token : null
  return typeof idToken === 'string' && idToken.length > 0 && idToken.length <= 8192 ? idToken : null
}

export async function signInWithGoogle(deps: SignInDeps, signal?: AbortSignal): Promise<SignInResult> {
  if (!googleAvailable(deps.google)) {
    return fail('sign_in_unavailable', 'Sign-in is not available in this build of the app.')
  }

  const state = randomToken()
  const nonce = randomToken()
  const pkce = createPkce()

  let loopback
  try {
    loopback = await startLoopback({ state, timeoutMs: deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS, signal })
  } catch (error) {
    if (error instanceof LoopbackError) return fail('sign_in_cancelled', 'Sign-in was cancelled.')
    console.error('sign-in: the local address could not be opened:', error instanceof Error ? error.name : 'unknown')
    return fail('failed', 'The app could not get ready to sign you in. Try again.')
  }

  let code: string
  try {
    await deps.openUrl(authorizationUrl({ clientId: deps.google.clientId, redirectUri: loopback.redirectUri, state, nonce, challenge: pkce.challenge }))
    code = await loopback.code
  } catch (error) {
    loopback.close()
    if (error instanceof LoopbackError) {
      if (error.reason === 'timeout') return fail('sign_in_cancelled', 'Sign-in took too long, so the app stopped waiting. Try again when you are ready.')
      if (error.reason === 'denied') return fail('sign_in_cancelled', 'Google sign-in was not completed.')
      return fail('sign_in_cancelled', 'Sign-in was cancelled.')
    }
    console.error('sign-in: the browser could not be opened:', error instanceof Error ? error.name : 'unknown')
    return fail('failed', 'The app could not open your browser to sign you in.')
  }

  let idToken: string | null
  try {
    idToken = await exchangeCode(deps, { code, verifier: pkce.verifier, redirectUri: loopback.redirectUri })
  } catch {
    return { ok: false, ...NETWORK_FAILURE }
  }
  if (!idToken) return fail('refused', 'Google did not complete the sign-in. Try again.')

  // The nonce ties this token to this sign-in. The server checks the token for real; this only catches a mix-up early.
  const claims = decodeIdTokenPayload(idToken)
  if (!claims || claims.nonce !== nonce) return fail('refused', 'Google did not complete the sign-in. Try again.')
  const email = typeof claims.email === 'string' && claims.email.length > 0 && claims.email.length <= 254 ? claims.email.toLowerCase() : null
  if (!email) return fail('refused', 'Google did not share your email address, so the app cannot sign you in.')

  let answer
  try {
    answer = await exchangeSession(deps.fetch, { idToken, appVersion: deps.appVersion, platform: deps.platform === undefined ? clientPlatform() : deps.platform })
  } catch (error) {
    if (error instanceof NetworkError) return { ok: false, ...NETWORK_FAILURE }
    throw error
  }
  if (answer.status !== 200) return { ok: false, ...describeSessionFailure(answer) }

  const body = answer.body as { session_token?: unknown; expires_at?: unknown } | null
  const token = body?.session_token
  const expiresAt = body?.expires_at
  if (typeof token !== 'string' || token.length === 0 || typeof expiresAt !== 'string' || Number.isNaN(new Date(expiresAt).getTime())) {
    return fail('failed', 'Better University answered in a way the app does not understand. Try again later.')
  }
  return { ok: true, token, expiresAt, email }
}
