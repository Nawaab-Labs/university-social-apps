import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/ipc'

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  openExternal: vi.fn(async () => undefined),
}))

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => electron.handlers.set(channel, fn) },
  shell: { openExternal: electron.openExternal },
  app: { isPackaged: false },
  BrowserWindow: class {},
  session: {},
}))

const chrome = vi.hoisted(() => ({ find: vi.fn<() => Promise<string | null>>() }))
vi.mock('../src/main/chrome', () => ({
  CHROME_DOWNLOAD_URL: 'https://www.google.com/chrome/',
  findChrome: chrome.find,
}))

import { CredentialVault } from '../src/main/credentials'
import { buildState, createHandlers, registerIpc, type IpcDeps } from '../src/main/ipc'
import { ResultStore } from '../src/main/resultStore'
import { ScrapeController } from '../src/main/scrapeController'
import { SettingsStore } from '../src/main/settings'
import { RENDERER_URL } from '../src/main/window'
import { aesCipher, useTempDir } from './helpers'
import { sampleAcademicHistory, sampleAcademics } from './fixtures'
import type { ScrapeOptions, ScrapeResult } from '../src/main/scraper/types'

const CREDS = { usn: '1XX00YY000', dob: { dd: '07', mm: '03', yyyy: '2001' }, secondFactor: { type: 'father_mobile', value: '58392716' } }
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

describe('IPC handlers', () => {
  const tmp = useTempDir()

  function build(options: { cipherAvailable?: boolean; visible?: boolean } = {}) {
    const cipher = aesCipher(undefined, options.cipherAvailable ?? true)
    const vault = new CredentialVault(cipher, join(tmp.path(), 'credentials.bin'))
    const store = new ResultStore({ cipher, filePath: join(tmp.path(), 'results.bin') })
    const settings = new SettingsStore(join(tmp.path(), 'settings.json'))
    const diagnosticsDir = join(tmp.path(), 'diagnostics')
    let finish!: (result: Partial<ScrapeResult>) => void
    let scrapeOptions!: ScrapeOptions
    const scrape = vi.fn(
      (given: ScrapeOptions) =>
        new Promise<ScrapeResult>((resolve) => {
          scrapeOptions = given
          finish = (result) => resolve({ schema_version: 1, errors: [], ...result })
          // Like the library, end when the student cancels.
          given.signal?.addEventListener('abort', () => finish({}))
        }),
    )
    const broadcast = vi.fn()
    const controller = new ScrapeController({
      scrape,
      vault,
      store,
      settings,
      cipher,
      findChrome: chrome.find,
      isWindowVisible: () => options.visible ?? true,
      diagnosticsDir,
      onChange: broadcast,
    })
    const smokeTest = vi.fn(async () => ({ chromeVersion: '1', url: 'about:blank' }))
    const deps: IpcDeps = {
      appVersion: '0.0.0-test',
      cipher,
      vault,
      store,
      settings,
      diagnosticsDir,
      scrape: controller,
      chrome: { running: false, smokeTest } as unknown as IpcDeps['chrome'],
    }
    const handlers = createHandlers(deps, broadcast)
    const call = (channel: string, ...args: unknown[]) => handlers[channel]!(...args)
    return { deps, call, broadcast, scrape, smokeTest, store, vault, settings, diagnosticsDir, controller, finish: (r: Partial<ScrapeResult> = {}) => finish(r), get scrapeOptions() { return scrapeOptions } }
  }

  beforeEach(() => {
    chrome.find.mockReset().mockResolvedValue(CHROME_PATH)
    electron.handlers.clear()
    electron.openExternal.mockClear()
  })

  it('exposes exactly the channels the preload and the window know about', () => {
    const { call: _ignored, deps, broadcast } = build()
    expect(Object.keys(createHandlers(deps, broadcast)).sort()).toEqual(Object.values(IPC).filter((c) => c !== IPC.stateChanged).sort())
  })

  describe('state', () => {
    it('reports Chrome, details, stored data, a fetch in progress and settings, and never a secret', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      const state = await buildState(t.deps)
      expect(state).toMatchObject({
        chrome: { found: true, path: CHROME_PATH },
        secureStorageAvailable: true,
        credentials: { saved: true, usn: '1XX00YY000' },
        stored: { academics: null, academic_history: null, fee_profile: null },
        scrape: { phase: 'idle', last: null },
        settings: { diagnostics: false },
      })
      const text = JSON.stringify(state)
      expect(text).not.toContain('58392716')
      expect(text).not.toContain('2001')
    })

    it('says Chrome is missing, with the download link', async () => {
      chrome.find.mockResolvedValue(null)
      const state = await buildState(build().deps)
      expect(state.chrome).toEqual({ found: false, downloadUrl: 'https://www.google.com/chrome/' })
    })

    it('shows the details as not saved when the keychain cannot open the file', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      await writeFile(join(tmp.path(), 'credentials.bin'), Buffer.from('garbage that is not ours, long enough to fail'))
      expect((await buildState(t.deps)).credentials).toEqual({ saved: false })
    })
  })

  describe('details', () => {
    it('saves, and the window can tell them saved but not read them back', async () => {
      const t = build()
      expect(await t.call(IPC.saveCredentials, CREDS)).toEqual({ ok: true })
      expect(t.broadcast).toHaveBeenCalled()
      expect(await t.vault.load()).toEqual({ ...CREDS })
      const raw = (await readFile(join(tmp.path(), 'credentials.bin'))).toString('latin1')
      expect(raw).not.toContain('58392716')
    })

    it('answers bad input in plain words, naming only the part', async () => {
      const t = build()
      expect(await t.call(IPC.saveCredentials, { ...CREDS, usn: 'nope' })).toMatchObject({ ok: false, error: 'invalid_input', message: expect.stringMatching(/USN/) })
      expect(await t.call(IPC.saveCredentials, { ...CREDS, dob: { dd: '40', mm: '1', yyyy: '2000' } })).toMatchObject({ ok: false, message: expect.stringMatching(/date of birth/) })
      expect(await t.call(IPC.saveCredentials, { ...CREDS, secondFactor: { type: 'abc_id', value: 'zz' } })).toMatchObject({ ok: false, message: expect.stringMatching(/second factor/) })
      expect(await t.vault.load()).toBeNull()
    })

    it('refuses when there is no keychain', async () => {
      const t = build({ cipherAvailable: false })
      expect(await t.call(IPC.saveCredentials, CREDS)).toMatchObject({ ok: false, error: 'secure_storage_unavailable' })
    })

    it('"Forget my details" also deletes the diagnostic snapshots, which can show what was typed', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      await mkdir(t.diagnosticsDir, { recursive: true })
      await writeFile(join(t.diagnosticsDir, 'login_rejected.html'), '<html>')
      expect(await t.call(IPC.clearCredentials)).toEqual({ ok: true })
      await expect(stat(t.diagnosticsDir)).rejects.toMatchObject({ code: 'ENOENT' })
      // And it is fine when there are none.
      expect(await t.call(IPC.clearCredentials)).toEqual({ ok: true })
    })

    it('"Forget my details" removes them', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      expect(await t.call(IPC.clearCredentials)).toEqual({ ok: true })
      expect(await t.vault.load()).toBeNull()
      await expect(stat(join(tmp.path(), 'credentials.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  describe('fetching', () => {
    it('starts a visible fetch for the saved details, only from the window', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      expect(await t.call(IPC.startScrape, { feeProfile: false })).toEqual({ ok: true })
      expect(t.scrapeOptions.headless).toBe(false)
      expect(t.scrapeOptions.stages).toEqual(['academics', 'academic_history'])
    })

    it('treats anything but a real true as "no fee profile"', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      await t.call(IPC.startScrape, { feeProfile: 'true' })
      expect(t.scrapeOptions.stages).not.toContain('fee_profile')
      t.controller.cancel()
      await t.controller.whenIdle()
      await t.call(IPC.startScrape, null)
      expect(t.scrapeOptions.stages).not.toContain('fee_profile')
    })

    it('says Chrome is missing instead of falling back to anything else', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      chrome.find.mockResolvedValue(null)
      expect(await t.call(IPC.startScrape, { feeProfile: false })).toMatchObject({ ok: false, error: 'chrome_not_installed', message: expect.stringContaining('google.com/chrome') })
      expect(t.scrape).not.toHaveBeenCalled()
    })

    it('needs saved details, and the window showing', async () => {
      const none = build()
      expect(await none.call(IPC.startScrape, { feeProfile: false })).toMatchObject({ ok: false, error: 'no_credentials' })
      const hidden = build({ visible: false })
      await hidden.call(IPC.saveCredentials, CREDS)
      expect(await hidden.call(IPC.startScrape, { feeProfile: false })).toMatchObject({ ok: false, error: 'not_present' })
      expect(hidden.scrape).not.toHaveBeenCalled()
    })

    it('carries the security code to the library and back', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      await t.call(IPC.startScrape, { feeProfile: false })
      const answer = t.scrapeOptions.onSecurityCode({ image: 'iVBORw0KGgo=', mime: 'image/png', attempt: 1, maxAttempts: 3 })
      expect((await buildState(t.deps)).scrape).toMatchObject({ phase: 'running', securityCode: { attempt: 1 } })
      expect(await t.call(IPC.submitSecurityCode, 'k4Pq')).toEqual({ ok: true })
      await expect(answer).resolves.toBe('k4Pq')
    })

    it('cancels', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      expect(await t.call(IPC.cancelScrape)).toMatchObject({ ok: false, error: 'not_running' })
      await t.call(IPC.startScrape, { feeProfile: false })
      expect(await t.call(IPC.cancelScrape)).toEqual({ ok: true })
      expect(t.scrapeOptions.signal?.aborted).toBe(true)
    })

    it('keeps details, data and the Chrome test untouched while a fetch runs', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      await t.call(IPC.startScrape, { feeProfile: false })
      expect(await t.call(IPC.clearCredentials)).toMatchObject({ ok: false, error: 'scrape_running' })
      expect(await t.call(IPC.deleteLocalData)).toMatchObject({ ok: false, error: 'scrape_running' })
      expect(await t.call(IPC.saveCredentials, CREDS)).toMatchObject({ ok: false, error: 'scrape_running' })
      expect(await t.call(IPC.chromeSmokeTest)).toMatchObject({ ok: false, error: 'scrape_running' })
      expect(t.smokeTest).not.toHaveBeenCalled()
      expect(await t.vault.load()).toEqual({ ...CREDS })
    })
  })

  describe('local results', () => {
    it('a finished fetch is saved encrypted, shown to the window, and deleted on request', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      await t.call(IPC.startScrape, { feeProfile: false })
      t.finish({ academics: sampleAcademics(), academic_history: sampleAcademicHistory() })
      await t.controller.whenIdle()

      const state = await buildState(t.deps)
      expect(state.stored.academics).not.toBeNull()
      expect(state.scrape).toMatchObject({ phase: 'idle', last: { outcome: 'ok' } })
      const results = (await t.call(IPC.getResults)) as Record<string, { savedAt: string; value: unknown } | null>
      expect(results['academics']?.value).toEqual(sampleAcademics())
      expect(results['academic_history']?.value).toEqual(sampleAcademicHistory())
      expect(results['fee_profile']).toBeNull()
      expect(new Date(results['academics']!.savedAt).getTime()).not.toBeNaN()
      const raw = (await readFile(join(tmp.path(), 'results.bin'))).toString('latin1')
      expect(raw).not.toContain('XX101')

      expect(await t.call(IPC.deleteLocalData)).toEqual({ ok: true })
      expect(await t.call(IPC.getResults)).toEqual({ academics: null, academic_history: null, fee_profile: null })
      await expect(stat(join(tmp.path(), 'results.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
      // The details are a separate choice.
      expect(await t.vault.load()).toEqual({ ...CREDS })
    })

    it('deleting local data also removes diagnostic snapshots', async () => {
      const t = build()
      await mkdir(t.diagnosticsDir, { recursive: true })
      await writeFile(join(t.diagnosticsDir, 'snapshot.html'), '<html>')
      await t.call(IPC.deleteLocalData)
      await expect(stat(t.diagnosticsDir)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('shows nothing, rather than failing, when the keychain is unavailable', async () => {
      const t = build({ cipherAvailable: false })
      expect(await t.call(IPC.getResults)).toEqual({ academics: null, academic_history: null, fee_profile: null })
    })
  })

  describe('settings', () => {
    it('diagnostics are off until the student turns them on, and only a real true does it', async () => {
      const t = build()
      expect((await buildState(t.deps)).settings.diagnostics).toBe(false)
      await t.call(IPC.setDiagnostics, 'yes')
      expect((await buildState(t.deps)).settings.diagnostics).toBe(false)
      await t.call(IPC.setDiagnostics, true)
      expect((await buildState(t.deps)).settings.diagnostics).toBe(true)
    })
  })

  describe('other calls', () => {
    it('opens only the fixed Chrome download page', async () => {
      const t = build()
      await t.call(IPC.openChromeDownload, 'https://evil.example')
      expect(electron.openExternal).toHaveBeenCalledExactlyOnceWith('https://www.google.com/chrome/')
    })

    it('runs the Chrome test only when Chrome is there', async () => {
      const t = build()
      expect(await t.call(IPC.chromeSmokeTest)).toMatchObject({ ok: true, chromeVersion: '1' })
      chrome.find.mockResolvedValue(null)
      expect(await t.call(IPC.chromeSmokeTest)).toMatchObject({ ok: false, error: 'chrome_not_installed' })
    })
  })

  describe('registerIpc', () => {
    const mainFrame = { url: RENDERER_URL }
    const windowWith = (frame: unknown, destroyed = false) => ({ isDestroyed: () => destroyed, webContents: { mainFrame: frame } }) as never

    it('answers the top frame of our own window and refuses every other sender', async () => {
      const t = build()
      registerIpc(t.deps, t.broadcast, () => windowWith(mainFrame))
      const handler = electron.handlers.get(IPC.getState)!
      await expect(handler({ senderFrame: mainFrame })).resolves.toMatchObject({ appVersion: '0.0.0-test' })
      for (const url of ['https://example.com/', 'file:///tmp/other.html', undefined]) {
        expect(() => handler({ senderFrame: { url } })).toThrow('untrusted sender')
      }
      expect(() => handler({})).toThrow('untrusted sender')
      for (const channel of Object.values(IPC).filter((c) => c !== IPC.stateChanged)) {
        expect(() => electron.handlers.get(channel)!({ senderFrame: { url: 'https://example.com/' } }, {})).toThrow('untrusted sender')
      }
      expect(t.scrape).not.toHaveBeenCalled()
    })

    it('refuses a frame inside the window, even one showing our own page', () => {
      const t = build()
      registerIpc(t.deps, t.broadcast, () => windowWith(mainFrame))
      for (const channel of Object.values(IPC).filter((c) => c !== IPC.stateChanged)) {
        expect(() => electron.handlers.get(channel)!({ senderFrame: { url: RENDERER_URL } }, {})).toThrow('untrusted sender')
      }
    })

    it('refuses everyone when there is no window, a destroyed one, or another window', () => {
      const t = build()
      const handler = () => electron.handlers.get(IPC.getState)!({ senderFrame: mainFrame })
      registerIpc(t.deps, t.broadcast, () => null)
      expect(handler).toThrow('untrusted sender')
      electron.handlers.clear()
      registerIpc(t.deps, t.broadcast, () => windowWith(mainFrame, true))
      expect(handler).toThrow('untrusted sender')
      electron.handlers.clear()
      registerIpc(t.deps, t.broadcast, () => windowWith({ url: RENDERER_URL }))
      expect(handler).toThrow('untrusted sender')
    })
  })
})
