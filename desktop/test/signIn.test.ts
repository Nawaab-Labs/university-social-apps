import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { authorizationUrl, decodeIdTokenPayload, googleAvailable, signInWithGoogle, type SignInDeps } from '../src/main/google/signIn'
import { CLIENT, EMAIL, fakeWorld, json, makeIdToken, SESSION_TOKEN } from './googleHelpers'

function deps(world: ReturnType<typeof fakeWorld>, extra: Partial<SignInDeps> = {}): SignInDeps {
  return { google: CLIENT, fetch: world.fetch, openUrl: world.openUrl, appVersion: '0.1.0-test', platform: 'macos', ...extra }
}

describe('sign in with Google', () => {
  it('asks Google for an authorization code with PKCE, on a loopback address, for the college account', async () => {
    const world = fakeWorld()
    await signInWithGoogle(deps(world))
    const url = world.auth
    expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('client_id')).toBe(CLIENT.clientId)
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('scope')).toBe('openid email')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('hd')).toBe('msrit.edu')
    expect(url.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(url.searchParams.get('state')!.length).toBeGreaterThanOrEqual(20)
    expect(url.searchParams.get('nonce')!.length).toBeGreaterThanOrEqual(20)
    // The secret goes only to the token endpoint, never into the browser's address.
    expect(url.toString()).not.toContain(CLIENT.clientSecret)
  })

  it('trades the code with the matching verifier and the same redirect, then the ID token once for a session', async () => {
    const world = fakeWorld()
    const result = await signInWithGoogle(deps(world))
    expect(result).toEqual({ ok: true, token: SESSION_TOKEN, expiresAt: '2027-01-01T00:00:00.000Z', email: EMAIL })

    const [google, session] = world.calls
    expect(world.calls).toHaveLength(2)
    const form = new URLSearchParams(String(google!.init.body))
    expect(form.get('code')).toBe('google-auth-code')
    expect(form.get('grant_type')).toBe('authorization_code')
    expect(form.get('client_id')).toBe(CLIENT.clientId)
    expect(form.get('client_secret')).toBe(CLIENT.clientSecret)
    expect(form.get('redirect_uri')).toBe(world.auth.searchParams.get('redirect_uri'))
    const verifier = form.get('code_verifier')!
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(world.auth.searchParams.get('code_challenge'))

    expect(session!.url).toBe('https://api.university.nawaablabs.com/api/v1/desktop/session')
    const sent = JSON.parse(String(session!.init.body)) as { id_token: string; client: unknown }
    expect(decodeIdTokenPayload(sent.id_token)).toMatchObject({ email: EMAIL.toUpperCase() })
    expect(sent.client).toEqual({ app_version: '0.1.0-test', platform: 'macos' })
    expect(Object.keys(sent).sort()).toEqual(['client', 'id_token'])
    // The Google client secret and the session exchange never mix.
    expect(String(session!.init.body)).not.toContain(CLIENT.clientSecret)
    expect(JSON.stringify(session!.init.headers)).not.toContain('Authorization')
  })

  it('only ever talks to Google and the API host, never the old address', async () => {
    const world = fakeWorld()
    await signInWithGoogle(deps(world))
    for (const call of world.calls) expect(call.url).toMatch(/^https:\/\/(oauth2\.googleapis\.com|api\.university\.nawaablabs\.com)\//)
  })

  it('does not follow redirects on any call', async () => {
    const world = fakeWorld()
    await signInWithGoogle(deps(world))
    for (const call of world.calls) expect(call.init.redirect).toBe('error')
  })

  it('is unavailable, and contacts nobody, in a build without the client', async () => {
    for (const google of [{ clientId: '', clientSecret: '' }, { clientId: 'id', clientSecret: '' }, { clientId: '  ', clientSecret: 'x' }]) {
      const world = fakeWorld()
      expect(googleAvailable(google)).toBe(false)
      expect(await signInWithGoogle(deps(world, { google }))).toMatchObject({ ok: false, error: 'sign_in_unavailable' })
      expect(world.openUrl).not.toHaveBeenCalled()
      expect(world.fetch).not.toHaveBeenCalled()
    }
  })

  describe('what the server says', () => {
    const cases: [string, number, unknown, Record<string, string>, string, RegExp][] = [
      ['switched off', 503, { error: 'Desktop sign-in is not available' }, {}, 'switched_off', /switched off/],
      ['not verified', 401, { error: 'Google sign-in could not be verified' }, {}, 'refused', /could not be verified/],
      ['a personal account', 403, { error: 'college_account_required' }, {}, 'not_college_account', /@msrit\.edu/],
      ['an account that is not eligible', 403, { error: 'account_not_eligible' }, {}, 'refused', /cannot use the desktop app/],
      ['no account yet', 409, { error: 'sign_up_in_app_first' }, {}, 'sign_up_first', /mobile app/],
      ['too many tries', 429, { error: 'Too many attempts, try again later' }, { 'Retry-After': '120' }, 'rate_limited', /2 minutes/],
      ['an old address', 410, { code: 'api_host_retired' }, {}, 'refused', /latest version/],
      ['a server fault', 500, { error: 'boom' }, {}, 'failed', /try again later/i],
    ]
    it.each(cases)('says so in plain words: %s', async (_name, status, body, headers, error, message) => {
      const world = fakeWorld({ session: () => json(status, body, headers) })
      const result = await signInWithGoogle(deps(world))
      expect(result).toMatchObject({ ok: false, error, message: expect.stringMatching(message) })
    })

    it('never shows the server\'s own text', async () => {
      const world = fakeWorld({ session: () => json(500, { error: 'SECRET INTERNAL DETAIL' }) })
      expect(JSON.stringify(await signInWithGoogle(deps(world)))).not.toContain('SECRET')
    })

    it('says the network is down when the server cannot be reached', async () => {
      const world = fakeWorld()
      const real = world.fetch
      world.fetch = vi.fn(async (url: string, init: RequestInit) => {
        if (url.startsWith('https://api.')) throw new TypeError('fetch failed')
        return real(url, init)
      })
      expect(await signInWithGoogle(deps(world))).toMatchObject({ ok: false, error: 'network', message: expect.stringMatching(/internet connection/) })
    })

    it('says so when the answer is not a session', async () => {
      for (const body of [{}, { session_token: '', expires_at: '2027-01-01T00:00:00Z' }, { session_token: 'x', expires_at: 'tomorrow' }, null]) {
        const world = fakeWorld({ session: () => json(200, body) })
        expect(await signInWithGoogle(deps(world))).toMatchObject({ ok: false, error: 'failed' })
      }
    })
  })

  describe('what Google says', () => {
    it('stops when Google refuses the code, without showing its words', async () => {
      const world = fakeWorld({ google: () => json(400, { error: 'invalid_grant', error_description: 'GOOGLE WORDS' }) })
      const result = await signInWithGoogle(deps(world))
      expect(result).toMatchObject({ ok: false, error: 'refused' })
      expect(JSON.stringify(result)).not.toContain('GOOGLE WORDS')
      expect(world.calls).toHaveLength(1)
    })

    it('stops when the token carries another sign-in\'s nonce, and never sends it to the server', async () => {
      const world = fakeWorld({ idTokenClaims: () => ({ nonce: 'someone-elses', email: EMAIL }) })
      expect(await signInWithGoogle(deps(world))).toMatchObject({ ok: false, error: 'refused' })
      expect(world.calls.every((call) => !call.url.startsWith('https://api.'))).toBe(true)
    })

    it('stops when there is no id token or no email', async () => {
      const noToken = fakeWorld({ google: () => json(200, { access_token: 'a' }) })
      expect(await signInWithGoogle(deps(noToken))).toMatchObject({ ok: false, error: 'refused' })
      const noEmail = fakeWorld({ idTokenClaims: (nonce) => ({ nonce }) })
      expect(await signInWithGoogle(deps(noEmail))).toMatchObject({ ok: false, error: 'refused', message: expect.stringMatching(/email/) })
      expect(noEmail.calls.every((call) => !call.url.startsWith('https://api.'))).toBe(true)
    })

    it('says the network is down when Google cannot be reached', async () => {
      const world = fakeWorld()
      world.fetch = vi.fn(async () => {
        throw new TypeError('fetch failed')
      })
      expect(await signInWithGoogle(deps(world))).toMatchObject({ ok: false, error: 'network' })
    })
  })

  describe('in the browser', () => {
    it('ignores a callback that does not carry this sign-in\'s state, and finishes with the real one', async () => {
      const world = fakeWorld({
        browser: async (auth) => {
          const redirect = auth.searchParams.get('redirect_uri')!
          expect((await fetch(`${redirect}?state=forged&code=evil-code`)).status).toBe(400)
          await (await fetch(`${redirect}?state=${auth.searchParams.get('state')}&code=google-auth-code`)).text()
        },
      })
      expect(await signInWithGoogle(deps(world))).toMatchObject({ ok: true })
      const form = new URLSearchParams(String(world.calls[0]!.init.body))
      expect(form.get('code')).toBe('google-auth-code')
    })

    it('ends politely when the student refuses on the Google page', async () => {
      const world = fakeWorld({
        browser: async (auth) => {
          const redirect = auth.searchParams.get('redirect_uri')!
          await (await fetch(`${redirect}?error=access_denied&state=${auth.searchParams.get('state')}`)).text()
        },
      })
      expect(await signInWithGoogle(deps(world))).toMatchObject({ ok: false, error: 'sign_in_cancelled' })
      expect(world.fetch).not.toHaveBeenCalled()
    })

    it('gives up when nobody finishes in the browser', async () => {
      const world = fakeWorld({ browser: async () => undefined })
      expect(await signInWithGoogle(deps(world, { timeoutMs: 40 }))).toMatchObject({ ok: false, error: 'sign_in_cancelled', message: expect.stringMatching(/too long/) })
      expect(world.fetch).not.toHaveBeenCalled()
    })

    it('stops when the student cancels', async () => {
      const controller = new AbortController()
      const world = fakeWorld({ browser: async () => void setTimeout(() => controller.abort(), 10) })
      expect(await signInWithGoogle(deps(world), controller.signal)).toMatchObject({ ok: false, error: 'sign_in_cancelled', message: expect.stringMatching(/cancelled/) })
    })

    it('says so when the browser cannot be opened, and stops listening', async () => {
      const world = fakeWorld({
        browser: async () => {
          throw new Error('no browser')
        },
      })
      expect(await signInWithGoogle(deps(world))).toMatchObject({ ok: false, error: 'failed', message: expect.stringMatching(/browser/) })
    })
  })

  it('builds the address without the secret, and decodes only well-formed tokens', () => {
    const url = authorizationUrl({ clientId: 'c', redirectUri: 'http://127.0.0.1:1/callback', state: 's', nonce: 'n', challenge: 'x' })
    expect(url.startsWith('https://accounts.google.com/o/oauth2/v2/auth?')).toBe(true)
    expect(decodeIdTokenPayload('nope')).toBeNull()
    expect(decodeIdTokenPayload('a.!!!.c')).toBeNull()
    expect(decodeIdTokenPayload(makeIdToken({ a: 1 }))).toEqual({ a: 1 })
    expect(decodeIdTokenPayload(`a.${Buffer.from('[1]').toString('base64url')}.c`)).toBeNull()
  })
})
