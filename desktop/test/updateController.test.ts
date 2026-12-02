import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UpdateController, type UpdateControllerOptions } from '../src/main/updateController'
import { fakeUpdater, jsonResponse, releaseList } from './updateHelpers'

const NOW = new Date('2026-12-03T10:00:00Z')

function build(options: Partial<UpdateControllerOptions> & { releases?: unknown; version?: string; updaterVersion?: string } = {}) {
  const fake = fakeUpdater(options.updaterVersion ?? '0.1.0-test.9')
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => jsonResponse(options.releases ?? releaseList({ tag: 'desktop-v0.1.0-test.9' }, { tag: 'desktop-v0.1.0-test.8' })))
  const onChange = vi.fn()
  const busy = vi.fn(() => false)
  const notifyAvailable = vi.fn()
  const controller = new UpdateController({
    mode: 'auto',
    currentVersion: options.version ?? '0.1.0-test.8',
    updater: fake.updater,
    fetch: options.fetch ?? fetch,
    busy,
    onChange,
    notifyAvailable,
    now: () => NOW,
    ...(options.mode ? { mode: options.mode } : {}),
  })
  return { ...fake, controller, fetch, onChange, busy, notifyAvailable }
}

describe('UpdateController', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('safety settings', () => {
    it('turns off every silent path and never allows a downgrade', () => {
      const t = build()
      expect(t.updater.autoDownload).toBe(false)
      expect(t.updater.autoInstallOnAppQuit).toBe(false)
      expect(t.updater.allowDowngrade).toBe(false)
      expect(t.updater.logger).toBeNull()
    })

    it('lets a test build see test builds and a final build only final ones', () => {
      expect(build({ version: '0.1.0-test.8' }).updater.allowPrerelease).toBe(true)
      expect(build({ version: '1.0.0' }).updater.allowPrerelease).toBe(false)
    })

    it('is off in a development run: no network, no timers', async () => {
      const t = build({ mode: 'off' })
      expect(t.controller.state).toEqual({ phase: 'off' })
      expect((await t.controller.check()).ok).toBe(false)
      vi.useFakeTimers()
      t.controller.start()
      await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60 * 1000)
      expect(t.fetch).not.toHaveBeenCalled()
    })
  })

  describe('checking', () => {
    it('offers the newest release with its notes, after electron-updater agrees, and does not download', async () => {
      const t = build({ releases: releaseList({ tag: 'desktop-v0.1.0-test.9', body: '## What is new\n- Fixed the thing.' }) })
      expect(await t.controller.check()).toEqual({ ok: true })
      expect(t.controller.state).toEqual({ phase: 'available', version: '0.1.0-test.9', notes: '• Fixed the thing.', manual: false })
      expect(t.fetch.mock.calls[0]![0]).toBe('https://api.github.com/repos/Nawaab-Labs/university-social-apps/releases?per_page=30')
      expect(t.updater.setFeedURL).toHaveBeenCalledWith({ provider: 'generic', url: 'https://github.com/Nawaab-Labs/university-social-apps/releases/download/desktop-v0.1.0-test.9' })
      expect(t.updater.downloadUpdate).not.toHaveBeenCalled()
      expect(t.updater.quitAndInstall).not.toHaveBeenCalled()
    })

    it('says nothing is new when this is the newest, without asking electron-updater', async () => {
      const t = build({ releases: releaseList({ tag: 'desktop-v0.1.0-test.8' }, { tag: 'desktop-v0.1.0-test.7' }) })
      expect(await t.controller.check()).toEqual({ ok: true })
      expect(t.controller.state).toEqual({ phase: 'idle', checkedAt: NOW.toISOString(), checkFailed: false })
      expect(t.updater.checkForUpdates).not.toHaveBeenCalled()
    })

    it('offers nothing when electron-updater disagrees about the version (a downgrade or a mismatched file)', async () => {
      const t = build({ updaterVersion: '0.1.0-test.5' })
      await t.controller.check()
      expect(t.controller.state).toMatchObject({ phase: 'idle', checkFailed: false })
      const stale = build({ updaterVersion: '0.1.0-test.8' })
      await stale.controller.check()
      expect(stale.controller.state).toMatchObject({ phase: 'idle' })
    })

    it('reports a failed check in plain words and keeps the state usable; a failed check keeps an earlier offer', async () => {
      const failing = vi.fn(async () => jsonResponse({}, 503))
      const t = build({ fetch: failing })
      const result = await t.controller.check()
      expect(result).toMatchObject({ ok: false, error: 'network', message: expect.stringContaining('internet') })
      expect(t.controller.state).toEqual({ phase: 'idle', checkedAt: null, checkFailed: true })

      const u = build()
      await u.controller.check()
      const offer = u.controller.state
      u.fetch.mockRejectedValueOnce(new Error('offline'))
      expect((await u.controller.check()).ok).toBe(false)
      expect(u.controller.state).toEqual(offer)
    })

    it('logs only the error code or name, never its text', async () => {
      const t = build({ fetch: vi.fn(async () => Promise.reject(Object.assign(new Error('https://secret.example/x'), { code: 'ENOTFOUND' }))) })
      await t.controller.check()
      const logged = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls)
      expect(logged).toContain('ENOTFOUND')
      expect(logged).not.toContain('secret.example')
      t.error(new Error('https://another.example/y'))
      expect(JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls)).not.toContain('another.example')
    })

    it('does not start a second check while one runs, nor disturb a download or a waiting restart', async () => {
      const t = build()
      await Promise.all([t.controller.check(), t.controller.check()])
      expect(t.fetch).toHaveBeenCalledTimes(1)
      await t.controller.download()
      expect(t.controller.state.phase).toBe('ready')
      await t.controller.check()
      expect(t.fetch).toHaveBeenCalledTimes(1)
      expect(t.controller.state.phase).toBe('ready')
    })

    it('in a .deb install offers the release page and never downloads', async () => {
      const t = build({ mode: 'manual' })
      await t.controller.check()
      expect(t.controller.state).toMatchObject({ phase: 'available', version: '0.1.0-test.9', manual: true })
      expect(t.controller.pageUrl).toBe('https://github.com/Nawaab-Labs/university-social-apps/releases/tag/desktop-v0.1.0-test.9')
      expect(t.updater.checkForUpdates).not.toHaveBeenCalled()
      expect(await t.controller.download()).toMatchObject({ ok: false, error: 'no_update' })
      expect(t.updater.downloadUpdate).not.toHaveBeenCalled()
    })

    it('has no page address except for an offered release in a .deb install', async () => {
      const t = build()
      expect(t.controller.pageUrl).toBeNull()
      await t.controller.check()
      expect(t.controller.pageUrl).toBeNull()
    })
  })

  describe('schedule', () => {
    it('checks shortly after start and then once a day, and stops when asked', async () => {
      vi.useFakeTimers()
      const t = build({ releases: [] })
      t.controller.start()
      t.controller.start()
      expect(t.fetch).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(9_000)
      expect(t.fetch).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      expect(t.fetch).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      expect(t.fetch).toHaveBeenCalledTimes(3)
      t.controller.stop()
      await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60 * 1000)
      expect(t.fetch).toHaveBeenCalledTimes(3)
    })

    it('tells the student once per version when a background check finds one, not for a click on Check', async () => {
      vi.useFakeTimers()
      const t = build()
      await t.controller.check()
      expect(t.notifyAvailable).not.toHaveBeenCalled()
      t.controller.start()
      await vi.advanceTimersByTimeAsync(9_000)
      expect(t.notifyAvailable).toHaveBeenCalledExactlyOnceWith('0.1.0-test.9')
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      expect(t.notifyAvailable).toHaveBeenCalledTimes(1)
    })
  })

  describe('consent', () => {
    it('downloads only after the student asks, shows progress, then waits for a second click to restart', async () => {
      const t = build()
      await t.controller.check()
      let finish!: () => void
      t.updater.downloadUpdate.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve([]))))
      const pending = t.controller.download()
      expect(t.controller.state).toEqual({ phase: 'downloading', version: '0.1.0-test.9', percent: 0 })
      t.progress(41.7)
      expect(t.controller.state).toEqual({ phase: 'downloading', version: '0.1.0-test.9', percent: 41 })
      const changes = t.onChange.mock.calls.length
      t.progress(41.9)
      expect(t.onChange.mock.calls.length).toBe(changes)
      finish()
      expect(await pending).toEqual({ ok: true })
      expect(t.controller.state).toEqual({ phase: 'ready', version: '0.1.0-test.9' })
      // Downloaded, but not installed and not told to install on quit.
      expect(t.updater.quitAndInstall).not.toHaveBeenCalled()
      expect(t.updater.autoInstallOnAppQuit).toBe(false)
      expect(await t.controller.install()).toEqual({ ok: true })
      expect(t.updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(false, true)
    })

    it('refuses to download or install when nothing was offered or downloaded', async () => {
      const t = build()
      expect(await t.controller.download()).toMatchObject({ ok: false, error: 'no_update' })
      expect(await t.controller.install()).toMatchObject({ ok: false, error: 'no_update' })
      await t.controller.check()
      expect(await t.controller.install()).toMatchObject({ ok: false, error: 'no_update' })
      expect(t.updater.downloadUpdate).not.toHaveBeenCalled()
      expect(t.updater.quitAndInstall).not.toHaveBeenCalled()
    })

    it('does not restart while a fetch, send or sign-in is open, and does once it is done', async () => {
      const t = build()
      await t.controller.check()
      await t.controller.download()
      t.busy.mockReturnValue(true)
      expect(await t.controller.install()).toMatchObject({ ok: false, error: 'update_busy' })
      expect(t.updater.quitAndInstall).not.toHaveBeenCalled()
      expect(t.controller.state.phase).toBe('ready')
      t.busy.mockReturnValue(false)
      expect(await t.controller.install()).toEqual({ ok: true })
    })

    it('goes back to the offer, with a message, when the download fails, and can try again', async () => {
      const t = build()
      await t.controller.check()
      t.updater.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('sha512 mismatch for https://x'), { code: 'ERR_CHECKSUM_MISMATCH' }))
      const result = await t.controller.download()
      expect(result).toMatchObject({ ok: false, error: 'network' })
      expect(t.controller.state).toMatchObject({ phase: 'available', version: '0.1.0-test.9', error: expect.stringContaining('could not be downloaded') })
      expect(await t.controller.download()).toEqual({ ok: true })
      expect(t.controller.state.phase).toBe('ready')
    })
  })
})
