/**
 * The desktop routes of the Better University API (DS-04, DS-05), as the server
 * documents them (`/api/v1/desktop/*` in its OpenAPI spec). Plain requests and
 * answers; the decisions about what to tell the student are in `messages.ts`.
 *
 * Nothing here logs. Tokens, ID tokens and bodies go only into requests.
 */

/** The API host. The old `university.nawaablabs.com` address is being retired and is never used. */
export const API_BASE = 'https://api.university.nawaablabs.com'

export type ClientPlatform = 'linux' | 'macos' | 'windows'

/** The server's names for the platforms it accepts, or null on any other. */
export function clientPlatform(platform: string = process.platform): ClientPlatform | null {
  switch (platform) {
    case 'darwin':
      return 'macos'
    case 'linux':
      return 'linux'
    case 'win32':
      return 'windows'
    default:
      return null
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** Nobody could be reached: offline, DNS, a timeout. The message names nothing about the request. */
export class NetworkError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('The server could not be reached.', options)
    this.name = 'NetworkError'
  }
}

export interface ApiAnswer {
  status: number
  /** The parsed JSON body, or null when it was not JSON. */
  body: unknown
  /** `Retry-After` in seconds, when the server gave one. */
  retryAfter: number | null
}

const REQUEST_TIMEOUT_MS = 30_000
/** An answer larger than this is not ours; stop reading. */
const MAX_ANSWER_BYTES = 1024 * 1024

export interface RequestOptions {
  token?: string
  body?: unknown
  appVersion: string
  timeoutMs?: number
}

async function call(fetchImpl: FetchLike, path: string, options: RequestOptions): Promise<ApiAnswer> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': `BetterUniversityDesktop/${options.appVersion}`,
  }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.token) headers.Authorization = `Bearer ${options.token}`
  let response: Response
  let text: string
  try {
    response = await fetchImpl(`${API_BASE}${path}`, {
      method: 'POST',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
    })
    text = await readCapped(response)
  } catch (error) {
    throw new NetworkError({ cause: error })
  }
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    // Not JSON (a proxy's page, for example): the status alone is what we go on.
  }
  const retry = Number(response.headers.get('retry-after'))
  return { status: response.status, body, retryAfter: Number.isFinite(retry) && retry > 0 ? Math.ceil(retry) : null }
}

async function readCapped(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_ANSWER_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw new Error('answer too large')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** The `error` code of an error body, when it is a short plain code. */
export function errorCodeOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const code = (body as { error?: unknown }).error
  return typeof code === 'string' && /^[A-Za-z0-9_ ]{1,80}$/.test(code) ? code : null
}

/** `POST /api/v1/desktop/session`: the Google ID token, once, for a push-only session. */
export function exchangeSession(
  fetchImpl: FetchLike,
  input: { idToken: string; appVersion: string; platform: ClientPlatform | null },
): Promise<ApiAnswer> {
  const client: { app_version: string; platform?: ClientPlatform } = { app_version: input.appVersion }
  if (input.platform) client.platform = input.platform
  return call(fetchImpl, '/api/v1/desktop/session', { appVersion: input.appVersion, body: { id_token: input.idToken, client } })
}

/** `POST /api/v1/desktop/logout`: ends the session. Always 204 when the server is reached. */
export function logoutSession(fetchImpl: FetchLike, input: { token: string; appVersion: string; timeoutMs?: number }): Promise<ApiAnswer> {
  return call(fetchImpl, '/api/v1/desktop/logout', { token: input.token, appVersion: input.appVersion, timeoutMs: input.timeoutMs })
}

/** `POST /api/v1/desktop/academics`: the push. */
export function postAcademics(fetchImpl: FetchLike, input: { token: string; appVersion: string; body: unknown }): Promise<ApiAnswer> {
  return call(fetchImpl, '/api/v1/desktop/academics', { token: input.token, appVersion: input.appVersion, body: input.body })
}
