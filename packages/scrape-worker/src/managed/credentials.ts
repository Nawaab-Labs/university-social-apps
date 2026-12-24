/**
 * The one place the worker decides what to send as credentials to our API
 * (scrape-worker.md SW-04). First match wins:
 *
 *   1. `WORKER_AUTH_MODE=oidc-file`: the projected Kubernetes service-account
 *      token in `WORKER_IDENTITY_TOKEN_FILE`, read again for every request so
 *      that rotation is picked up.
 *   2. `WORKER_AUTH_MODE=identity-token`: the Cloud Run job's Google identity
 *      token for `WORKER_JOB_AUDIENCE`, from the metadata server.
 *   3. `WORKER_API_KEY`: a per-worker key.
 *
 * `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`, when both are set, add
 * the Cloudflare Access headers to every request. No key, token or secret is
 * put in an error message.
 */
import { readFile } from 'node:fs/promises'

export type Env = Record<string, string | undefined>
export type AuthMode = 'oidc-file' | 'identity-token' | 'key'

const METADATA_IDENTITY_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity'
const REFRESH_MARGIN_MS = 5 * 60 * 1000
const FALLBACK_TTL_MS = 30 * 60 * 1000
const METADATA_TIMEOUT_MS = 5000

const present = (value: string | undefined): value is string => typeof value === 'string' && value.trim() !== ''

/** `exp` of a JWT in milliseconds, or null. Read, not trusted: the server verifies. */
function expiryMs(jwt: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown }
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null
  } catch {
    return null
  }
}

export interface Credentials {
  mode: AuthMode
  headers(extra?: Record<string, string>): Promise<Record<string, string>>
  /** Forget a cached token, for example after a 401. */
  invalidate(): void
}

/** Throws, naming the variable, when no usable identity is configured: managed mode refuses to start. */
export function createCredentials(env: Env, { fetchImpl = fetch, now = Date.now }: { fetchImpl?: typeof fetch; now?: () => number } = {}): Credentials {
  const requested = env.WORKER_AUTH_MODE?.trim() ?? ''
  let mode: AuthMode
  if (requested === 'oidc-file') {
    if (!present(env.WORKER_IDENTITY_TOKEN_FILE)) throw new Error('WORKER_AUTH_MODE=oidc-file needs WORKER_IDENTITY_TOKEN_FILE.')
    mode = requested
  } else if (requested === 'identity-token') {
    if (!present(env.WORKER_JOB_AUDIENCE)) throw new Error('WORKER_AUTH_MODE=identity-token needs WORKER_JOB_AUDIENCE.')
    mode = requested
  } else if (requested !== '') {
    throw new Error('WORKER_AUTH_MODE is not recognised. Use "oidc-file" or "identity-token", or leave it unset and give WORKER_API_KEY.')
  } else if (present(env.WORKER_API_KEY)) {
    mode = 'key'
  } else {
    throw new Error('No worker identity: set WORKER_AUTH_MODE (oidc-file or identity-token) or WORKER_API_KEY.')
  }

  let cached: { token: string; refreshAt: number } | null = null
  let inFlight: Promise<string> | null = null

  async function fileToken(): Promise<string> {
    let token: string
    try {
      token = (await readFile(env.WORKER_IDENTITY_TOKEN_FILE!.trim(), 'utf8')).trim()
    } catch (error) {
      throw new Error('The identity token file could not be read.', { cause: error })
    }
    if (!token) throw new Error('The identity token file is empty.')
    return token
  }

  async function metadataToken(): Promise<string> {
    const url = `${METADATA_IDENTITY_URL}?audience=${encodeURIComponent(env.WORKER_JOB_AUDIENCE!.trim())}&format=full`
    let response: Response
    try {
      response = await fetchImpl(url, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(METADATA_TIMEOUT_MS) })
    } catch (error) {
      throw new Error(`Could not reach the metadata server for an identity token (${(error as Error).name}).`, { cause: error })
    }
    if (!response.ok) throw new Error(`The metadata server refused an identity token (HTTP ${response.status}).`)
    const token = (await response.text()).trim()
    if (!token) throw new Error('The metadata server returned an empty identity token.')
    cached = { token, refreshAt: (expiryMs(token) ?? now() + FALLBACK_TTL_MS) - REFRESH_MARGIN_MS }
    return token
  }

  async function bearer(): Promise<string> {
    if (mode === 'key') return env.WORKER_API_KEY!.trim()
    if (mode === 'oidc-file') return fileToken()
    if (cached && now() < cached.refreshAt) return cached.token
    // One refresh at a time: a burst of requests must not fan out.
    inFlight ??= metadataToken().finally(() => { inFlight = null })
    return inFlight
  }

  return {
    mode,
    async headers(extra = {}) {
      const out: Record<string, string> = { Authorization: `Bearer ${await bearer()}` }
      if (present(env.CF_ACCESS_CLIENT_ID) && present(env.CF_ACCESS_CLIENT_SECRET)) {
        out['CF-Access-Client-Id'] = env.CF_ACCESS_CLIENT_ID.trim()
        out['CF-Access-Client-Secret'] = env.CF_ACCESS_CLIENT_SECRET.trim()
      }
      return { ...out, ...extra }
    },
    invalidate() { cached = null },
  }
}
