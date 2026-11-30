import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AccountController, type AccountDeps } from '../src/main/desktop/account'
import { SessionStore } from '../src/main/desktop/sessionStore'
import { aesCipher, useTempDir } from './helpers'
import { CLIENT, EMAIL, fakeWorld, json, SESSION_TOKEN } from './googleHelpers'

describe('SessionStore', () => {
  const tmp = useTempDir()
  const file = () => join(tmp.path(), 'desktop-session.bin')
  const session = { token: SESSION_TOKEN, expiresAt: '2027-01-01T00:00:00.000Z', email: EMAIL }

  it('keeps the token encrypted and tells the window who, never the token', async () => {
    const store = new SessionStore(aesCipher(), file(), () => new Date('2026-12-01T00:00:00Z'))
    await store.save(session)
    const raw = (await readFile(file())).toString('latin1')
    expect(raw).not.toContain(SESSION_TOKEN)
    expect(raw).not.toContain('msrit')
    expect(await store.load()).toEqual(session)
    expect(await store.user()).toEqual({ email: EMAIL, expiresAt: session.expiresAt })
    expect(JSON.stringify(await store.user())).not.toContain(SESSION_TOKEN)
  })

  it('is signed out when nothing is saved', async () => {
    const store = new SessionStore(aesCipher(), file())
    expect(await store.load()).toBeNull()
    expect(await store.user()).toBeNull()
  })

  it('keeps a session past the first expiry the server named, because the server slides it while it is used', async () => {
    let now = new Date('2026-12-01T00:00:00Z')
    const store = new SessionStore(aesCipher(), file(), () => now)
    await store.save(session)
    now = new Date('2027-01-15T00:00:00.000Z')
    expect(await store.load()).toEqual(session)
  })

  it('drops a session after the server\'s 90-day limit, and removes the file', async () => {
    let now = new Date('2026-12-01T00:00:00Z')
    const store = new SessionStore(aesCipher(), file(), () => now)
    await store.save(session)
    now = new Date('2027-03-01T00:00:00.000Z')
    expect(await store.load()).toBeNull()
    await expect(stat(file())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('treats a file from another keychain, or a damaged one, as signed out', async () => {
    await new SessionStore(aesCipher(), file()).save(session)
    expect(await new SessionStore(aesCipher(), file()).load()).toBeNull()
    await writeFile(file(), Buffer.from('not ours'))
    expect(await new SessionStore(aesCipher(), file()).user()).toBeNull()
  })

  it('refuses to save without a keychain', async () => {
    await expect(new SessionStore(aesCipher(undefined, false), file()).save(session)).rejects.toMatchObject({ name: 'SecureStorageUnavailableError' })
  })

  it('clears', async () => {
    const store = new SessionStore(aesCipher(), file(), () => new Date('2026-12-01T00:00:00Z'))
    await store.save(session)
    await store.clear()
    expect(await store.load()).toBeNull()
    await store.clear()
  })
})

describe('AccountController', () => {
  const tmp = useTempDir()

  function build(options: { world?: ReturnType<typeof fakeWorld>; google?: typeof CLIENT; cipherAvailable?: boolean; signInTimeoutMs?: number; fetch?: AccountDeps['fetch'] } = {}) {
    const world = options.world ?? fakeWorld()
    const cipher = aesCipher(undefined, options.cipherAvailable ?? true)
    const sessions = new SessionStore(cipher, join(tmp.path(), 'desktop-session.bin'), () => new Date('2026-12-01T00:00:00Z'))
    const onChange = vi.fn()
    const deps: AccountDeps = {
      google: options.google ?? CLIENT,
      fetch: options.fetch ?? world.fetch,
      openUrl: world.openUrl,
      sessions,
      cipher,
      appVersion: '0.1.0-test',
      platform: 'linux',
      onChange,
      signInTimeoutMs: options.signInTimeoutMs,
    }
    return { account: new AccountController(deps), world, sessions, onChange }
  }

  it('signs in, keeps the session, and shows who', async () => {
    const t = build()
    expect(await t.account.state(false)).toEqual({ available: true, user: null, busy: null })
    expect(await t.account.signIn()).toEqual({ ok: true })
    expect(await t.account.state(false)).toEqual({ available: true, user: { email: EMAIL, expiresAt: '2027-01-01T00:00:00.000Z' }, busy: null })
    expect(await t.account.token()).toBe(SESSION_TOKEN)
    expect(JSON.stringify(await t.account.state(false))).not.toContain(SESSION_TOKEN)
    expect(t.onChange).toHaveBeenCalled()
  })

  it('shows "signing in" while the browser is open, and one sign-in at a time', async () => {
    let release!: () => void
    const wait = new Promise<void>((resolve) => (release = resolve))
    const world = fakeWorld({
      browser: async (auth) => {
        await wait
        const redirect = auth.searchParams.get('redirect_uri')!
        await (await fetch(`${redirect}?state=${auth.searchParams.get('state')}&code=c`)).text()
      },
    })
    const t = build({ world })
    const first = t.account.signIn()
    await vi.waitFor(async () => expect((await t.account.state(false)).busy).toBe('signing_in'))
    expect(await t.account.signIn()).toMatchObject({ ok: false, error: 'sign_in_busy' })
    expect(await t.account.signOut()).toMatchObject({ ok: false, error: 'sign_in_busy' })
    release()
    expect(await first).toEqual({ ok: true })
    expect((await t.account.state(false)).busy).toBeNull()
  })

  it('opens one sign-in for two clicks in the same instant, and Cancel stops that one', async () => {
    const world = fakeWorld({ browser: async () => undefined })
    const t = build({ world })
    const first = t.account.signIn()
    const second = t.account.signIn()
    expect(await second).toMatchObject({ ok: false, error: 'sign_in_busy' })
    // The refused click must not have disturbed the first sign-in.
    expect(t.account.signingIn).toBe(true)
    await vi.waitFor(() => expect(world.openUrl).toHaveBeenCalledTimes(1))
    expect(t.account.cancelSignIn()).toEqual({ ok: true })
    expect(await first).toMatchObject({ ok: false, error: 'sign_in_cancelled' })
    expect(world.openUrl).toHaveBeenCalledTimes(1)
    expect(t.account.signingIn).toBe(false)
  })

  it('can be cancelled before the keychain check has answered', async () => {
    const world = fakeWorld()
    const t = build({ world })
    const run = t.account.signIn()
    expect(t.account.cancelSignIn()).toEqual({ ok: true })
    expect(await run).toMatchObject({ ok: false, error: 'sign_in_cancelled' })
    expect(world.openUrl).not.toHaveBeenCalled()
  })

  it('can be cancelled, and nothing is kept', async () => {
    const world = fakeWorld({ browser: async () => undefined })
    const t = build({ world })
    const run = t.account.signIn()
    await vi.waitFor(() => expect(world.openUrl).toHaveBeenCalled())
    expect(t.account.cancelSignIn()).toEqual({ ok: true })
    expect(await run).toMatchObject({ ok: false, error: 'sign_in_cancelled' })
    expect(await t.account.token()).toBeNull()
    expect(t.account.cancelSignIn()).toMatchObject({ ok: false, error: 'not_running' })
    expect((await t.account.state(false)).busy).toBeNull()
  })

  it('keeps nothing when the server says no, and passes the plain words on', async () => {
    const t = build({ world: fakeWorld({ session: () => json(409, { error: 'sign_up_in_app_first' }) }) })
    expect(await t.account.signIn()).toMatchObject({ ok: false, error: 'sign_up_first' })
    expect(await t.account.token()).toBeNull()
  })

  it('has no sign-in in a build made without the client', async () => {
    const t = build({ google: { clientId: '', clientSecret: '' } })
    expect(await t.account.state(false)).toMatchObject({ available: false })
    expect(await t.account.signIn()).toMatchObject({ ok: false, error: 'sign_in_unavailable' })
    expect(t.world.openUrl).not.toHaveBeenCalled()
  })

  it('refuses to sign in with no keychain, because it could not keep the session safely', async () => {
    const t = build({ cipherAvailable: false })
    expect(await t.account.signIn()).toMatchObject({ ok: false, error: 'secure_storage_unavailable' })
    expect(t.world.openUrl).not.toHaveBeenCalled()
  })

  it('signs out here and at the server', async () => {
    const t = build()
    await t.account.signIn()
    expect(await t.account.signOut()).toEqual({ ok: true, serverNotified: true })
    const logout = t.world.calls.at(-1)!
    expect(logout.url).toBe('https://api.university.nawaablabs.com/api/v1/desktop/logout')
    expect((logout.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SESSION_TOKEN}`)
    expect(await t.account.token()).toBeNull()
    expect((await t.account.state(false)).user).toBeNull()
  })

  it('signs out here even when the server cannot be reached, and says so', async () => {
    let online = true
    const world = fakeWorld()
    const t = build({
      world,
      fetch: async (url, init) => {
        if (!online) throw new TypeError('fetch failed')
        return world.fetch(url, init)
      },
    })
    await t.account.signIn()
    online = false
    expect(await t.account.signOut()).toEqual({ ok: true, serverNotified: false })
    expect(await t.account.token()).toBeNull()
  })

  it('signing out when signed out is fine', async () => {
    const t = build()
    expect(await t.account.signOut()).toEqual({ ok: true, serverNotified: true })
    expect(t.world.fetch).not.toHaveBeenCalled()
  })

  it('forgets a session the server turned down', async () => {
    const t = build()
    await t.account.signIn()
    await t.account.sessionEnded()
    expect(await t.account.token()).toBeNull()
  })

  it('reports "sending" while a send is going on', async () => {
    const t = build()
    expect((await t.account.state(true)).busy).toBe('sending')
  })
})
