import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_OCR_ENDPOINT, IPC } from '../src/shared/ipc'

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
import { AccountController } from '../src/main/desktop/account'
import { SendHistoryStore } from '../src/main/desktop/historyStore'
import { PushController } from '../src/main/desktop/push'
import { SessionStore } from '../src/main/desktop/sessionStore'
import { buildState, createHandlers, registerIpc, sendStateToWindow, type IpcDeps } from '../src/main/ipc'
import { ResultStore } from '../src/main/resultStore'
import { CATALOGUE } from '../src/main/scraper/catalogue'
import { ScraperData } from '../src/main/scraper/data'
import { ScraperHub } from '../src/main/scraper/hub'
import { ScraperInstaller } from '../src/main/scraper/install'
import { ScrapeController } from '../src/main/scrapeController'
import { createSafeStorageCipher, type Cipher, type SafeStorageLike } from '../src/main/secureStorage'
import { SettingsStore } from '../src/main/settings'
import { UpdateController } from '../src/main/updateController'
import { RENDERER_URL } from '../src/main/window'
import { aesCipher, useTempDir } from './helpers'
import { fakeUpdater, jsonResponse, releaseList } from './updateHelpers'
import { sampleAcademicHistory, sampleAcademics } from './fixtures'
import { CLIENT, EMAIL, fakeWorld, SESSION_TOKEN } from './googleHelpers'
import type { ScrapeOptions, ScrapeResult } from '../src/main/scraper/types'

const CREDS = { usn: '1XX00YY000', dob: { dd: '07', mm: '03', yyyy: '2001' }, secondFactor: { type: 'father_mobile', value: '58392716' } }
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

describe('IPC handlers', () => {
  const tmp = useTempDir()

  function build(options: { cipher?: Cipher; cipherAvailable?: boolean; visible?: boolean; google?: typeof CLIENT; world?: ReturnType<typeof fakeWorld> } = {}) {
    const cipher = options.cipher ?? aesCipher(undefined, options.cipherAvailable ?? true)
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
      createOcrClient: () => ({ signal }) => new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(null), { once: true })
      }),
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
    const world = options.world ?? fakeWorld()
    const sessions = new SessionStore(cipher, join(tmp.path(), 'desktop-session.bin'), () => new Date('2026-12-01T00:00:00Z'))
    const history = new SendHistoryStore(cipher, join(tmp.path(), 'send-history.bin'))
    const installer = new ScraperInstaller({ root: join(tmp.path(), 'scrapers'), catalogue: CATALOGUE, fetch: async () => Promise.reject(new Error('offline')) })
    const scrapers = new ScraperHub({
      msrit: controller,
      installer,
      catalogue: CATALOGUE,
      data: new ScraperData(cipher, join(tmp.path(), 'scraper-data')),
      cipher,
      filePath: join(tmp.path(), 'scraper-choice.json'),
      nodePath: process.execPath,
      isWindowVisible: () => options.visible ?? true,
      pickFolder: async () => null,
      confirmFolder: async () => false,
      saveExport: async () => false,
      onChange: broadcast,
    })
    const account = new AccountController({
      google: options.google ?? CLIENT,
      fetch: world.fetch,
      openUrl: world.openUrl,
      sessions,
      cipher,
      appVersion: '0.0.0-test',
      platform: 'macos',
      onChange: broadcast,
    })
    const push = new PushController({
      account,
      store,
      settings,
      history,
      cipher,
      fetch: world.fetch,
      appVersion: '0.0.0-test',
      platform: 'macos',
      libraryVersion: '0.1.0',
      isWindowVisible: () => options.visible ?? true,
      scrapeRunning: () => scrapers.running,
      onChange: broadcast,
    })
    const deps: IpcDeps = {
      account,
      push,
      history,
      appVersion: '0.0.0-test',
      cipher,
      vault,
      store,
      settings,
      diagnosticsDir,
      localOcr: { state: { status: 'pending', endpoint: DEFAULT_OCR_ENDPOINT, message: 'Choose whether to enable on-device OCR.' }, setConsent: vi.fn(async () => undefined) },
      scrapers,
      update: new UpdateController({ mode: 'off', currentVersion: '0.0.0-test', updater: fakeUpdater().updater, fetch: world.fetch, busy: () => false, onChange: broadcast }),
      chrome: { running: false, smokeTest } as unknown as IpcDeps['chrome'],
    }
    const handlers = createHandlers(deps, broadcast)
    const call = (channel: string, ...args: unknown[]) => handlers[channel]!(...args)
    return { deps, call, broadcast, scrape, smokeTest, store, vault, settings, diagnosticsDir, controller, world, sessions, history, account, push, finish: (r: Partial<ScrapeResult> = {}) => finish(r), get scrapeOptions() { return scrapeOptions } }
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
        settings: { diagnostics: false, ocr: { mode: 'automatic', endpoint: DEFAULT_OCR_ENDPOINT } },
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

  describe('a refused keychain (DESK-20)', () => {
    /** A keychain that gives its key only while `state.give` is true. */
    function flippable(state: { give: boolean }): SafeStorageLike {
      const marker = Buffer.from('K:')
      return {
        isAsyncEncryptionAvailable: async () => true,
        encryptStringAsync: async (plain) => {
          if (!state.give) throw new Error('Error while encrypting')
          return Buffer.concat([marker, Buffer.from(plain)])
        },
        decryptStringAsync: async (data) => {
          if (!state.give) throw new Error('temporarily unavailable')
          return { result: data.subarray(marker.length).toString(), shouldReEncrypt: false }
        },
      }
    }

    it('reports the keychain as ready, refused or unavailable, and leaves "no keychain" to the last', async () => {
      expect((await buildState(build().deps)).keychain).toBe('ready')
      const refused = await buildState(build({ cipher: createSafeStorageCipher(flippable({ give: false }), 'darwin') }).deps)
      expect(refused).toMatchObject({ keychain: 'refused', secureStorageAvailable: true })
      expect(await buildState(build({ cipherAvailable: false }).deps)).toMatchObject({ keychain: 'unavailable', secureStorageAvailable: false })
    })

    it('lets the student save details, fetch and see results, with nothing written to disk', async () => {
      const t = build({ cipher: createSafeStorageCipher(flippable({ give: false }), 'darwin') })
      expect(await t.call(IPC.saveCredentials, CREDS)).toEqual({ ok: true })
      expect(await buildState(t.deps)).toMatchObject({ credentials: { saved: true, usn: '1XX00YY000' } })
      expect(await t.call(IPC.startScrape, { feeProfile: false })).toEqual({ ok: true })
      t.finish({ academics: sampleAcademics() })
      await t.controller.whenIdle()
      expect((await buildState(t.deps)).stored.academics).not.toBeNull()
      expect((await t.call(IPC.getResults)) as { academics: unknown }).toMatchObject({ academics: { value: sampleAcademics() } })
      await expect(stat(join(tmp.path(), 'credentials.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(stat(join(tmp.path(), 'results.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('"Save my details" fails while refused and succeeds once the keychain agrees', async () => {
      const state = { give: false }
      const t = build({ cipher: createSafeStorageCipher(flippable(state), 'darwin') })
      await t.call(IPC.saveCredentials, CREDS)
      expect(await t.call(IPC.saveToKeychain)).toMatchObject({ ok: false, error: 'keychain_refused' })
      await expect(stat(join(tmp.path(), 'credentials.bin'))).rejects.toMatchObject({ code: 'ENOENT' })

      state.give = true
      expect(await t.call(IPC.saveToKeychain)).toEqual({ ok: true })
      expect((await stat(join(tmp.path(), 'credentials.bin'))).isFile()).toBe(true)
      expect(await t.vault.load()).toEqual({ ...CREDS, secondFactor: { type: 'father_mobile', value: '58392716' } })
      expect(t.broadcast).toHaveBeenCalled()
    })

    it('ignores the diagnostics setting while refused, so no page snapshot can reach the disk', async () => {
      const refused = build({ cipher: createSafeStorageCipher(flippable({ give: false }), 'darwin') })
      await refused.settings.setDiagnostics(true)
      await refused.call(IPC.saveCredentials, CREDS)
      await refused.call(IPC.startScrape, { feeProfile: false })
      expect(refused.scrapeOptions.diagnosticsDir).toBeUndefined()
      expect(refused.scrapeOptions.log).toBeUndefined()
      refused.controller.cancel()
      await refused.controller.whenIdle()

      // With a working keychain the same setting still turns snapshots on.
      const ready = build({ cipher: createSafeStorageCipher(flippable({ give: true }), 'darwin') })
      await ready.settings.setDiagnostics(true)
      await ready.call(IPC.saveCredentials, CREDS)
      await ready.call(IPC.startScrape, { feeProfile: false })
      expect(ready.scrapeOptions.diagnosticsDir).toBe(ready.diagnosticsDir)
      ready.controller.cancel()
      await ready.controller.whenIdle()
    })

    it('does not save during a fetch, and says there is no keychain when there is none', async () => {
      const running = build({ cipher: createSafeStorageCipher(flippable({ give: false }), 'darwin') })
      await running.call(IPC.saveCredentials, CREDS)
      await running.call(IPC.startScrape, { feeProfile: false })
      expect(await running.call(IPC.saveToKeychain)).toMatchObject({ ok: false, error: 'scrape_running' })
      running.controller.cancel()
      await running.controller.whenIdle()
      expect(await build({ cipherAvailable: false }).call(IPC.saveToKeychain)).toMatchObject({ ok: false, error: 'secure_storage_unavailable' })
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

    it('requires the current request ID to switch to manual entry and submit a code', async () => {
      const t = build()
      // This scenario needs an in-flight recognizer rather than the default consent fallback.
      await t.call(IPC.setOcrSettings, { mode: 'automatic', provider: 'external', endpoint: 'https://ocr.example.test/v1/ocr' })
      await t.call(IPC.saveCredentials, CREDS)
      await t.call(IPC.startScrape, { feeProfile: false })
      const answer = t.scrapeOptions.onSecurityCode({ image: 'iVBORw0KGgo=', mime: 'image/png', attempt: 1, maxAttempts: 3 })
      const { scrape } = await buildState(t.deps)
      if (scrape.phase !== 'running' || !scrape.securityCode) throw new Error('No security code prompt')
      const { requestId } = scrape.securityCode
      expect(scrape.securityCode).toMatchObject({ attempt: 1, mode: 'automatic' })
      expect(await t.call(IPC.useManualSecurityCode, {})).toMatchObject({ ok: false, error: 'invalid_input' })
      expect(await t.call(IPC.useManualSecurityCode, 'stale')).toMatchObject({ ok: false, error: 'not_running' })
      expect(await t.call(IPC.useManualSecurityCode, requestId)).toEqual({ ok: true })
      expect((await buildState(t.deps)).scrape).toMatchObject({ securityCode: { requestId, mode: 'manual' } })
      expect(await t.call(IPC.submitSecurityCode, 'k4Pq')).toMatchObject({ ok: false, error: 'invalid_input' })
      expect(await t.call(IPC.submitSecurityCode, 'k4Pq', 'stale')).toMatchObject({ ok: false, error: 'not_running' })
      expect(await t.call(IPC.submitSecurityCode, 1234, requestId)).toMatchObject({ ok: false, error: 'invalid_input' })
      expect(await t.call(IPC.submitSecurityCode, 'k4Pq', requestId)).toEqual({ ok: true })
      await expect(answer).resolves.toBe('k4Pq')
      t.finish()
      await t.controller.whenIdle()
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

    it('separates explicit local permission from provider preferences, even without Chrome', async () => {
      chrome.find.mockResolvedValue(null)
      const t = build()
      expect(await t.call(IPC.setLocalOcrConsent, 'true')).toMatchObject({ ok: false, error: 'invalid_input' })
      await t.call(IPC.setOcrSettings, { mode: 'manual', provider: 'external', endpoint: DEFAULT_OCR_ENDPOINT, localConsent: 'allowed' })
      expect((await t.settings.get()).ocr.localConsent).toBe('pending')
      expect(t.deps.localOcr.setConsent).not.toHaveBeenCalled()
      expect(await t.call(IPC.setLocalOcrConsent, true)).toEqual({ ok: true })
      expect((await t.settings.get()).ocr.localConsent).toBe('allowed')
      expect(t.deps.localOcr.setConsent).toHaveBeenCalledWith('allowed')
      await t.call(IPC.setLocalOcrConsent, false)
      expect((await t.settings.get()).ocr.localConsent).toBe('denied')
      expect(t.deps.localOcr.setConsent).toHaveBeenCalledWith('denied')
    })

    it('validates and persists the selected OCR mode and endpoint', async () => {
      const t = build()
      const ocr = { mode: 'manual', provider: 'external', localConsent: 'pending', endpoint: 'http://localhost:8765/v1/ocr' }
      expect(await t.call(IPC.setOcrSettings, { ...ocr, endpoint: ` ${ocr.endpoint} ` })).toEqual({ ok: true })
      expect(t.broadcast).toHaveBeenCalledOnce()
      expect((await buildState(t.deps)).settings.ocr).toEqual(ocr)

      for (const invalid of [undefined, null, [], {}, { ...ocr, mode: true }, { ...ocr, endpoint: 8 }]) {
        expect(await t.call(IPC.setOcrSettings, invalid)).toMatchObject({ ok: false, error: 'invalid_input' })
      }
      for (const endpoint of [
        'ftp://localhost/v1/ocr',
        'http://ocr.example.test/v1/ocr',
        'http://localhost.example.test/v1/ocr',
        'http://127.0.0.2/v1/ocr',
        'https:ocr.example.test/v1/ocr',
        'https://user:example@ocr.example.test/v1/ocr',
        'https://@ocr.example.test/v1/ocr',
        'https://ocr.example.test/v1/ocr?token=example',
        'https://ocr.example.test/v1/ocr?',
        'https://ocr.example.test/v1/ocr#example',
        'https://ocr.example.test/v1/ocr#',
        'https://ocr.example.test\\v1/ocr',
        'https://ocr.example.test/v1\n/ocr',
      ]) {
        const result = await t.call(IPC.setOcrSettings, { mode: 'automatic', provider: 'external', endpoint })
        expect(result).toMatchObject({ ok: false, error: 'invalid_input' })
        expect(JSON.stringify(result)).not.toContain(endpoint)
      }
      expect((await buildState(t.deps)).settings.ocr).toEqual(ocr)
      expect(t.broadcast).toHaveBeenCalledOnce()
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

  describe('signing in and sending', () => {
    const BOTH = { datasets: ['academics', 'academic_history'] }
    async function withRecords(t: ReturnType<typeof build>) {
      await t.store.save('academics', sampleAcademics())
      await t.store.save('academic_history', sampleAcademicHistory())
    }

    it('the state says whether sign-in is possible, who is signed in, and how many sends there are, and never the token', async () => {
      const t = build()
      expect(await buildState(t.deps)).toMatchObject({ account: { available: true, user: null, busy: null }, send: { history: { count: 0, lastAt: null } } })
      expect(await t.call(IPC.signIn)).toEqual({ ok: true })
      const state = await buildState(t.deps)
      expect(state.account.user).toMatchObject({ email: EMAIL })
      expect(JSON.stringify(state)).not.toContain(SESSION_TOKEN)
      expect(t.broadcast).toHaveBeenCalled()
      expect(await buildState(build({ google: { clientId: '', clientSecret: '' } }).deps)).toMatchObject({ account: { available: false } })
    })

    it('the session is stored encrypted', async () => {
      const t = build()
      await t.call(IPC.signIn)
      const raw = (await readFile(join(tmp.path(), 'desktop-session.bin'))).toString('latin1')
      expect(raw).not.toContain(SESSION_TOKEN)
    })

    it('sends the ticked data sets, shows the answer, keeps a history line, and the window can read it', async () => {
      const t = build()
      await withRecords(t)
      await t.call(IPC.signIn)
      const result = await t.call(IPC.sendRecords, BOTH)
      expect(result).toMatchObject({ ok: true, outcome: { storedCourses: ['XX101'], historyStored: true, rejected: [], droppedFields: [] } })
      expect(JSON.stringify(result)).not.toContain(SESSION_TOKEN)
      const sent = t.world.calls.at(-1)!
      expect(sent.url).toBe('https://api.university.nawaablabs.com/api/v1/desktop/academics')
      expect((sent.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SESSION_TOKEN}`)

      const history = (await t.call(IPC.getSendHistory)) as { result: string; coursesStored: number }[]
      expect(history).toHaveLength(1)
      expect(history[0]).toMatchObject({ result: 'sent', coursesStored: 1, datasets: ['academics', 'academic_history'] })
      expect((await buildState(t.deps)).send.history.count).toBe(1)
      expect((await buildState(t.deps)).settings.sendSelection).toEqual(['academics', 'academic_history'])
      // The history on disk holds no value.
      const raw = (await readFile(join(tmp.path(), 'send-history.bin'))).toString('latin1')
      expect(raw).not.toContain('XX101')
    })

    it('goes through the IPC handler, with the same guards as every other call', async () => {
      const t = build()
      await withRecords(t)
      // Not signed in yet.
      expect(await t.call(IPC.sendRecords, BOTH)).toMatchObject({ ok: false, error: 'not_signed_in' })
      await t.call(IPC.signIn)
      // Only the two sets DS-03 allows can be named; anything else is not a choice.
      expect(await t.call(IPC.sendRecords, { datasets: ['fee_profile'] })).toMatchObject({ ok: false, error: 'nothing_selected' })
      expect(t.world.calls.some((call) => call.url.endsWith('/academics'))).toBe(false)
    })

    it('refuses to send while the window is hidden', async () => {
      const t = build({ visible: false })
      await withRecords(t)
      await t.call(IPC.signIn)
      expect(await t.call(IPC.sendRecords, BOTH)).toMatchObject({ ok: false, error: 'window_hidden' })
    })

    it('signs out', async () => {
      const t = build()
      await t.call(IPC.signIn)
      expect(await t.call(IPC.signOut)).toEqual({ ok: true, serverNotified: true })
      expect((await buildState(t.deps)).account.user).toBeNull()
    })

    it('cancels a sign-in', async () => {
      const t = build({ world: fakeWorld({ browser: async () => undefined }) })
      const run = t.call(IPC.signIn) as Promise<unknown>
      await vi.waitFor(() => expect(t.world.openUrl).toHaveBeenCalled())
      expect((await buildState(t.deps)).account.busy).toBe('signing_in')
      expect(await t.call(IPC.cancelSignIn)).toEqual({ ok: true })
      expect(await run).toMatchObject({ ok: false, error: 'sign_in_cancelled' })
    })

    it('"Forget my details" also removes the sign-in and the history, and tells the server', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      await t.call(IPC.signIn)
      await t.history.add({ at: '2026-12-01T10:00:00.000Z', datasets: ['academics'], result: 'sent', coursesStored: 1, historyStored: false, rejected: 0, droppedFields: 0, leftOut: 0 })
      expect((await buildState(t.deps)).send.history.count).toBe(1)

      expect(await t.call(IPC.clearCredentials)).toEqual({ ok: true })
      const state = await buildState(t.deps)
      expect(state.account.user).toBeNull()
      expect(state.send.history).toEqual({ count: 0, lastAt: null })
      expect(await t.call(IPC.getSendHistory)).toEqual([])
      await expect(stat(join(tmp.path(), 'desktop-session.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(stat(join(tmp.path(), 'send-history.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(t.world.calls.at(-1)!.url).toBe('https://api.university.nawaablabs.com/api/v1/desktop/logout')
      // And it is fine when there is nothing.
      expect(await t.call(IPC.clearCredentials)).toEqual({ ok: true })
    })

    it('"Forget my details" removes the rest even when one step fails, and says so', async () => {
      const t = build()
      await t.call(IPC.saveCredentials, CREDS)
      await t.history.add({ at: '2026-12-01T10:00:00.000Z', datasets: ['academics'], result: 'sent', coursesStored: 1, historyStored: false, rejected: 0, droppedFields: 0, leftOut: 0 })
      vi.spyOn(t.account, 'signOut').mockRejectedValue(new Error('boom /private/path'))
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      expect(await t.call(IPC.clearCredentials)).toMatchObject({ ok: false, error: 'failed' })
      expect(await t.vault.load()).toBeNull()
      expect(await t.history.list()).toEqual([])
      expect(JSON.stringify(quiet.mock.calls)).not.toContain('/private/path')
      quiet.mockRestore()
    })

    it('a state that cannot be built does not break the window: logged by name, skipped', async () => {
      const t = build()
      vi.spyOn(t.history, 'summary').mockRejectedValue(Object.assign(new Error('EACCES: /private/path'), { name: 'EACCES' }))
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const send = vi.fn()
      sendStateToWindow(t.deps, send)
      await vi.waitFor(() => expect(quiet).toHaveBeenCalled())
      expect(send).not.toHaveBeenCalled()
      expect(JSON.stringify(quiet.mock.calls)).toContain('EACCES')
      expect(JSON.stringify(quiet.mock.calls)).not.toContain('/private/path')
      quiet.mockRestore()
      const ok = vi.fn()
      vi.mocked(t.history.summary).mockRestore()
      sendStateToWindow(t.deps, ok)
      await vi.waitFor(() => expect(ok).toHaveBeenCalledWith(expect.objectContaining({ appVersion: '0.0.0-test' })))
    })

    it('"Forget my details" waits for a send or a sign-in in progress', async () => {
      const t = build({ world: fakeWorld({ browser: async () => undefined }) })
      const run = t.call(IPC.signIn) as Promise<unknown>
      await vi.waitFor(() => expect(t.world.openUrl).toHaveBeenCalled())
      expect(await t.call(IPC.clearCredentials)).toMatchObject({ ok: false, error: 'sign_in_busy' })
      t.account.cancelSignIn()
      await run
    })

    it('does not delete the sign-in or history when only the local records are deleted', async () => {
      const t = build()
      await t.call(IPC.signIn)
      await t.call(IPC.deleteLocalData)
      expect((await buildState(t.deps)).account.user).not.toBeNull()
    })

    it('shows an empty history, rather than failing, without a keychain', async () => {
      const t = build({ cipherAvailable: false })
      expect(await t.call(IPC.getSendHistory)).toEqual([])
      expect(await buildState(t.deps)).toMatchObject({ account: { user: null }, send: { history: { count: 0 } } })
    })
  })

  describe('updates', () => {
    function withUpdates(mode: 'auto' | 'manual') {
      const t = build()
      const fake = fakeUpdater()
      const busy = vi.fn(() => false)
      t.deps.update = new UpdateController({
        mode,
        currentVersion: '0.1.0-test.8',
        updater: fake.updater,
        fetch: async () => jsonResponse(releaseList({ tag: 'desktop-v0.1.0-test.9' })),
        busy,
        onChange: t.broadcast,
      })
      return { ...t, fake, busy }
    }

    it('shows the update state to the window', async () => {
      const t = withUpdates('auto')
      expect((await buildState(t.deps)).update).toEqual({ phase: 'idle', checkedAt: null, checkFailed: false })
      await t.call(IPC.checkForUpdate)
      expect((await buildState(t.deps)).update).toMatchObject({ phase: 'available', version: '0.1.0-test.9', manual: false })
      expect((await buildState(build().deps)).update).toEqual({ phase: 'off' })
    })

    it('checks, downloads and restarts one step at a time, each only when called', async () => {
      const t = withUpdates('auto')
      expect(await t.call(IPC.installUpdate)).toMatchObject({ ok: false, error: 'no_update' })
      expect(await t.call(IPC.downloadUpdate)).toMatchObject({ ok: false, error: 'no_update' })
      expect(await t.call(IPC.checkForUpdate)).toEqual({ ok: true })
      expect(t.fake.updater.downloadUpdate).not.toHaveBeenCalled()
      expect(await t.call(IPC.downloadUpdate)).toEqual({ ok: true })
      expect(t.fake.updater.quitAndInstall).not.toHaveBeenCalled()
      t.busy.mockReturnValue(true)
      expect(await t.call(IPC.installUpdate)).toMatchObject({ ok: false, error: 'update_busy' })
      t.busy.mockReturnValue(false)
      expect(await t.call(IPC.installUpdate)).toEqual({ ok: true })
      expect(t.fake.updater.quitAndInstall).toHaveBeenCalledTimes(1)
    })

    it('ignores anything the window passes with these calls', async () => {
      const t = withUpdates('auto')
      await t.call(IPC.checkForUpdate, { url: 'https://evil.example/', version: '9.9.9' })
      await t.call(IPC.downloadUpdate, 'https://evil.example/')
      expect(t.fake.updater.setFeedURL).toHaveBeenCalledWith({ provider: 'generic', url: expect.stringContaining('/desktop-v0.1.0-test.9') })
      expect(t.fake.updater.setFeedURL).not.toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('evil') }))
    })

    it('opens the release page only for a build that cannot update itself, at an address it built', async () => {
      const auto = withUpdates('auto')
      await auto.call(IPC.checkForUpdate)
      expect(await auto.call(IPC.openUpdatePage)).toMatchObject({ ok: false, error: 'no_update' })
      expect(electron.openExternal).not.toHaveBeenCalled()
      const manual = withUpdates('manual')
      await manual.call(IPC.checkForUpdate)
      expect(await manual.call(IPC.openUpdatePage, 'https://evil.example/')).toEqual({ ok: true })
      expect(electron.openExternal).toHaveBeenCalledExactlyOnceWith('https://github.com/Nawaab-Labs/university-social-apps/releases/tag/desktop-v0.1.0-test.9')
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
