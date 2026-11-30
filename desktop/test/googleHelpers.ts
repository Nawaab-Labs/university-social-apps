import { vi } from 'vitest'
import type { FetchLike } from '../src/main/desktop/api'

/** Invented values only. */
export const CLIENT = { clientId: 'test-client-id.apps.example', clientSecret: 'test-client-secret-value' }
export const SESSION_TOKEN = 'session-token-value-for-tests'
export const EMAIL = 'student.test@msrit.example'

export function makeIdToken(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'RS256' })}.${part(claims)}.${Buffer.from('signature').toString('base64url')}`
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
}

export interface Recorded {
  url: string
  init: RequestInit
}

/**
 * Plays Google and the Better University server. `openUrl` stands in for the student's browser:
 * it reads the authorization address and sends the browser back to the loopback address, as Google would.
 */
export function fakeWorld(
  options: {
    session?: () => Response
    academics?: (body: unknown) => Response
    google?: (form: URLSearchParams) => Response
    idTokenClaims?: (nonce: string) => Record<string, unknown>
    browser?: (authUrl: URL) => Promise<void>
  } = {},
) {
  const calls: Recorded[] = []
  let auth!: URL
  const fetchImpl: FetchLike = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    if (url === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String(init.body))
      if (options.google) return options.google(form)
      const nonce = auth.searchParams.get('nonce') ?? ''
      return json(200, {
        access_token: 'access-token-we-never-keep',
        id_token: makeIdToken(options.idTokenClaims?.(nonce) ?? { nonce, email: EMAIL.toUpperCase(), email_verified: true, hd: 'msrit.example' }),
      })
    }
    if (url === 'https://api.university.nawaablabs.com/api/v1/desktop/session') {
      return options.session ? options.session() : json(200, { session_token: SESSION_TOKEN, token_type: 'Bearer', expires_at: '2027-01-01T00:00:00.000Z' })
    }
    if (url === 'https://api.university.nawaablabs.com/api/v1/desktop/academics') {
      const body: unknown = JSON.parse(String(init.body))
      return options.academics
        ? options.academics(body)
        : json(200, { received_at: '2026-12-01T10:00:00.000Z', stored: { course_records: [{ offering_id: 'a', course_code: 'XX101' }], academic_history: true }, rejected: [], dropped_fields: [] })
    }
    if (url === 'https://api.university.nawaablabs.com/api/v1/desktop/logout') return new Response(null, { status: 204 })
    throw new Error(`unexpected request to ${url}`)
  })
  const openUrl = vi.fn(async (url: string) => {
    auth = new URL(url)
    if (options.browser) return options.browser(auth)
    const redirect = auth.searchParams.get('redirect_uri')!
    const answer = await fetch(`${redirect}?state=${encodeURIComponent(auth.searchParams.get('state')!)}&code=google-auth-code`)
    await answer.text()
  })
  return { fetch: fetchImpl, openUrl, calls, get auth() { return auth } }
}
