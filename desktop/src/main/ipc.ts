import { ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { rm } from 'node:fs/promises'
import { DATASET_NAMES } from '../shared/datasets'
import {
  IPC,
  OCR_ENDPOINT_GUIDANCE,
  type ActionError,
  type ActionResult,
  type AppState,
  type SmokeTestInfo,
  type StoredResults,
} from '../shared/ipc'
import { CHROME_DOWNLOAD_URL, findChrome } from './chrome'
import { ChromeAlreadyRunningError, type ChromeSession } from './chromeSession'
import { CredentialVault, InvalidCredentialsError } from './credentials'
import type { AccountController } from './desktop/account'
import type { SendHistoryStore } from './desktop/historyStore'
import type { PushController } from './desktop/push'
import type { LocalOcrService } from './localOcr'
import type { ResultStore } from './resultStore'
import { ChromeNotInstalledError } from './scraper/errors'
import type { ScraperHub } from './scraper/hub'
import { SecureStorageDecryptError, SecureStorageUnavailableError, saveSessionToKeychain, type Cipher } from './secureStorage'
import type { SettingsStore } from './settings'
import type { UpdateController } from './updateController'
import { isTrustedUrl } from './window'

export interface IpcDeps {
  appVersion: string
  cipher: Cipher
  vault: CredentialVault
  store: ResultStore
  chrome: ChromeSession
  /** The chosen scraper: MSRIT's controller behind it, or another scraper's run. */
  scrapers: ScraperHub
  settings: SettingsStore
  localOcr: Pick<LocalOcrService, 'state' | 'setConsent'>
  /** The Better University sign-in (DS-04) and sending (DS-05). */
  account: AccountController
  push: PushController
  history: SendHistoryStore
  /** Update checks and the student-approved download and restart (DESK-14). */
  update: UpdateController
  /** Folder the library writes snapshots into when diagnostics are on. */
  diagnosticsDir: string
}

type Failure = Extract<ActionResult, { ok: false }>

function fail(error: ActionError, message: string): Failure {
  return { ok: false, error, message }
}

export async function buildState(deps: IpcDeps): Promise<AppState> {
  const chromePath = await findChrome()
  const secureAvailable = await deps.cipher.isAvailable()
  const keychain = deps.cipher.keychain ? await deps.cipher.keychain.status() : secureAvailable ? 'ready' : 'unavailable'
  let credentials: AppState['credentials'] = { saved: false }
  if (secureAvailable) {
    try {
      credentials = await deps.vault.status()
    } catch (error) {
      // Unreadable (for example the keychain changed): show as not saved so the student can re-enter it.
      if (!(error instanceof SecureStorageDecryptError)) throw error
    }
  }
  const stored: AppState['stored'] = { academics: null, academic_history: null, fee_profile: null }
  if (secureAvailable) {
    for (const name of DATASET_NAMES) {
      try {
        stored[name] = (await deps.store.savedAt(name))?.toISOString() ?? null
      } catch (error) {
        if (!(error instanceof SecureStorageDecryptError)) throw error
      }
    }
  }
  const settings = await deps.settings.get()
  const account = await accountState(deps, secureAvailable)
  const history = secureAvailable ? await historySummary(deps) : { count: 0, lastAt: null }
  // Read first: it also loads the choice that decides which run `scrape` shows.
  const scrapers = await deps.scrapers.state()
  return {
    appVersion: deps.appVersion,
    platform: process.platform,
    chrome: chromePath ? { found: true, path: chromePath } : { found: false, downloadUrl: CHROME_DOWNLOAD_URL },
    chromeRunning: deps.chrome.running,
    secureStorageAvailable: secureAvailable,
    keychain,
    credentials,
    stored,
    scrape: deps.scrapers.scrapeState,
    scrapers,
    settings,
    localOcr: deps.localOcr.state,
    account,
    send: { history },
    update: deps.update.state,
  }
}

/**
 * Builds the state and hands it to `send`. A state that cannot be built (a file
 * that cannot be read, say) is logged by error name only and skipped: the window
 * keeps what it has and the app keeps working.
 */
export function sendStateToWindow(deps: IpcDeps, send: (state: AppState) => void): void {
  buildState(deps)
    .then(send)
    .catch((error: unknown) => {
      console.error('updating the window failed:', error instanceof Error ? error.name : 'unknown')
    })
}

async function accountState(deps: IpcDeps, secureAvailable: boolean): Promise<AppState['account']> {
  // Without a keychain nothing is stored, so there is no session to look for.
  if (!secureAvailable) return { available: deps.account.available, user: null, busy: deps.account.signingIn ? 'signing_in' : deps.push.sending ? 'sending' : null }
  return deps.account.state(deps.push.sending)
}

async function historySummary(deps: IpcDeps): Promise<AppState['send']['history']> {
  try {
    return await deps.history.summary()
  } catch (error) {
    if (!(error instanceof SecureStorageDecryptError)) throw error
    return { count: 0, lastAt: null }
  }
}

async function loadResults(deps: IpcDeps): Promise<StoredResults> {
  const results: StoredResults = { academics: null, academic_history: null, fee_profile: null }
  if (!(await deps.cipher.isAvailable())) return results
  for (const name of DATASET_NAMES) {
    try {
      const [value, savedAt] = await Promise.all([deps.store.load(name), deps.store.savedAt(name)])
      if (value && savedAt) (results as unknown as Record<string, unknown>)[name] = { savedAt: savedAt.toISOString(), value }
    } catch (error) {
      if (!(error instanceof SecureStorageDecryptError)) throw error
    }
  }
  return results
}

export type Handler = (...args: unknown[]) => Promise<unknown>

/**
 * Every call the window may make, by channel. Pure of Electron, so tests call
 * these directly; `registerIpc` adds the sender check.
 */
export function createHandlers(deps: IpcDeps, broadcast: () => void): Record<string, Handler> {
  return {
    [IPC.getState]: () => buildState(deps),

    [IPC.openChromeDownload]: async () => {
      // A fixed URL: the window cannot choose what we open.
      await shell.openExternal(CHROME_DOWNLOAD_URL)
    },

    [IPC.chromeSmokeTest]: async (): Promise<ActionResult<SmokeTestInfo>> => {
      if (deps.scrapers.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
      if (!(await findChrome())) return fail('chrome_not_installed', 'Google Chrome is not installed.')
      try {
        return { ok: true, ...(await deps.chrome.smokeTest()) }
      } catch (error) {
        if (error instanceof ChromeNotInstalledError) return fail('chrome_not_installed', 'Google Chrome is not installed.')
        if (error instanceof ChromeAlreadyRunningError) return fail('chrome_already_running', error.message)
        console.error('chrome smoke test failed:', error instanceof Error ? error.name : 'unknown')
        return fail('chrome_launch_failed', 'Chrome could not be started.')
      }
    },

    [IPC.saveCredentials]: async (input): Promise<ActionResult> => {
      if (deps.scrapers.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
      try {
        await deps.vault.save(input)
        broadcast()
        return { ok: true }
      } catch (error) {
        if (error instanceof InvalidCredentialsError) {
          const message = {
            usn: 'Enter your USN, for example 1MS00XX000.',
            dob: 'Enter your date of birth as the portal has it.',
            secondFactor: 'Enter the digits for your second factor, and choose which one it is.',
          }[error.field]
          return fail('invalid_input', message)
        }
        if (error instanceof SecureStorageUnavailableError) {
          return fail('secure_storage_unavailable', 'This computer has no keychain to keep your details safely.')
        }
        console.error('saving credentials failed:', error instanceof Error ? error.name : 'unknown')
        return fail('failed', 'Could not save your details.')
      }
    },

    // "Save my details", offered after the student refused keychain access: ask again, then write this run's
    // details and records to disk, encrypted.
    [IPC.saveToKeychain]: async (): Promise<ActionResult> => {
      if (deps.scrapers.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
      try {
        const status = await saveSessionToKeychain(deps.cipher)
        broadcast()
        if (status === 'ready') return { ok: true }
        if (status === 'unavailable') return fail('secure_storage_unavailable', 'This computer has no keychain to keep your details safely.')
        return fail('keychain_refused', 'The keychain still refused, so nothing was saved.')
      } catch (error) {
        console.error('saving to the keychain failed:', error instanceof Error ? error.name : 'unknown')
        return fail('failed', 'Could not save your details.')
      }
    },

    // "Forget my details": removes the keychain-protected file, and the diagnostic snapshots too, because
    // a failed login's page copy can show the typed USN, date of birth or second factor. The Better University
    // sign-in and the record of what was sent go as well (DESK-09).
    [IPC.clearCredentials]: async (): Promise<ActionResult> => {
      if (deps.scrapers.running) return fail('scrape_running', 'A fetch is running. Cancel it first.')
      if (deps.push.sending) return fail('send_busy', 'A send is in progress. Wait for it to finish.')
      if (deps.account.signingIn) return fail('sign_in_busy', 'Sign-in is open. Cancel it first.')
      // Each step on its own: one that fails (a locked file, no network) must not leave the others undone.
      const steps: [string, () => Promise<unknown>][] = [
        ['details', () => deps.vault.clear()],
        ['scraper details', () => deps.scrapers.forgetAllDetails()],
        ['diagnostics', () => rm(deps.diagnosticsDir, { recursive: true, force: true })],
        ['sign-in', () => deps.account.signOut()],
        ['history', () => deps.history.clear()],
      ]
      let failed = false
      for (const [name, step] of steps) {
        try {
          await step()
        } catch (error) {
          failed = true
          console.error(`forgetting details: the ${name} step failed:`, error instanceof Error ? error.name : 'unknown')
        }
      }
      broadcast()
      if (failed) return fail('failed', 'Some of your details could not be removed from this computer. Try again, and if it keeps happening, delete the app’s data folder yourself.')
      broadcast()
      return { ok: true }
    },

    [IPC.startScrape]: async (request): Promise<ActionResult> => {
      const feeProfile = typeof request === 'object' && request !== null && (request as { feeProfile?: unknown }).feeProfile === true
      return deps.scrapers.start({ feeProfile })
    },

    [IPC.cancelScrape]: async (): Promise<ActionResult> => deps.scrapers.cancel(),

    [IPC.useManualSecurityCode]: async (requestId): Promise<ActionResult> => deps.scrapers.useManualSecurityCode(requestId),

    [IPC.submitSecurityCode]: async (code, requestId): Promise<ActionResult> => deps.scrapers.submitSecurityCode(code, requestId),

    [IPC.getResults]: () => loadResults(deps),

    // "Delete local data": the stored records and any diagnostic snapshots. The saved details stay (see "Forget my details").
    [IPC.deleteLocalData]: async (): Promise<ActionResult> => {
      if (deps.scrapers.running) return fail('scrape_running', 'A fetch is running. Cancel it first.')
      await deps.store.clear()
      await deps.scrapers.deleteAllResults()
      await rm(deps.diagnosticsDir, { recursive: true, force: true })
      broadcast()
      return { ok: true }
    },

    [IPC.setDiagnostics]: async (on): Promise<ActionResult> => {
      await deps.settings.setDiagnostics(on === true)
      broadcast()
      return { ok: true }
    },

    [IPC.setOcrSettings]: async (options): Promise<ActionResult> => {
      if (deps.scrapers.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
      try {
        if (!(await deps.settings.setOcrSettings(options))) {
          return fail('invalid_input', `Choose an OCR mode and enter a valid endpoint. ${OCR_ENDPOINT_GUIDANCE}`)
        }
        broadcast()
        return { ok: true }
      } catch {
        return fail('failed', 'Could not save your OCR settings.')
      }
    },

    [IPC.setLocalOcrConsent]: async (allowed): Promise<ActionResult> => {
      if (typeof allowed !== 'boolean') return fail('invalid_input', 'Choose whether to enable on-device OCR.')
      try {
        await deps.settings.setLocalOcrConsent(allowed)
        // Persist consent first, then manage the shared local service. Do not hold IPC for model startup.
        void deps.localOcr.setConsent(allowed ? 'allowed' : 'denied')
        broadcast()
        return { ok: true }
      } catch {
        return fail('failed', 'Could not save on-device OCR permission.')
      }
    },

    [IPC.signIn]: () => deps.account.signIn(),

    [IPC.cancelSignIn]: async (): Promise<ActionResult> => deps.account.cancelSignIn(),

    [IPC.signOut]: async () => {
      if (deps.push.sending) return fail('send_busy', 'A send is in progress. Wait for it to finish.')
      return deps.account.signOut()
    },

    // The window passes the names of the ticked data sets; the main process
    // checks them, builds the body itself and needs the window to be showing (DS-08).
    [IPC.sendRecords]: async (request) => {
      // Only the bundled MSRIT scraper may upload (SW-03). Other scrapers' results are also kept in separate
      // files that sending never reads.
      if (!(await deps.scrapers.msritSelected())) return fail('refused', 'Only records from the built-in MSRIT scraper can be sent.')
      return deps.push.send(request)
    },

    [IPC.selectScraper]: (id) => deps.scrapers.select(id),
    [IPC.installScraper]: (id) => deps.scrapers.install(id),
    [IPC.cancelInstall]: async (): Promise<ActionResult> => deps.scrapers.cancelInstall(),
    [IPC.removeScraper]: (id) => deps.scrapers.remove(id),
    // These take no argument: the folder comes from the system picker and the consent is a system dialog.
    [IPC.attachFolder]: () => deps.scrapers.attachFolder(),
    [IPC.approveFolder]: () => deps.scrapers.approveFolder(),
    [IPC.detachFolder]: () => deps.scrapers.detachFolder(),
    [IPC.saveScraperDetails]: (id, values) => deps.scrapers.saveDetails(id, values),
    [IPC.clearScraperDetails]: () => deps.scrapers.clearDetails(),
    [IPC.getScraperResults]: () => deps.scrapers.results(),
    [IPC.exportScraperResults]: () => deps.scrapers.exportResults(),

    [IPC.getSendHistory]: async () => {
      if (!(await deps.cipher.isAvailable())) return []
      try {
        return await deps.history.list()
      } catch (error) {
        if (!(error instanceof SecureStorageDecryptError)) throw error
        return []
      }
    },

    // Updates (DESK-14). None takes an argument: the main process knows which release it offered.
    [IPC.checkForUpdate]: () => deps.update.check(),
    [IPC.downloadUpdate]: () => deps.update.download(),
    [IPC.installUpdate]: () => deps.update.install(),
    [IPC.openUpdatePage]: async (): Promise<ActionResult> => {
      // A fixed address built from the release the app itself found; the window cannot choose what we open.
      const url = deps.update.pageUrl
      if (!url) return fail('no_update', 'There is no update page to open.')
      await shell.openExternal(url)
      return { ok: true }
    },
  }
}

/**
 * Register every handler. Each one refuses callers that are not our own page,
 * in the top frame of our own window (not a frame inside it).
 */
export function registerIpc(deps: IpcDeps, broadcast: () => void, getWindow: () => BrowserWindow | null): void {
  for (const [channel, handler] of Object.entries(createHandlers(deps, broadcast))) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const window = getWindow()
      const frame = event.senderFrame
      if (!frame || !window || window.isDestroyed() || frame !== window.webContents.mainFrame || !isTrustedUrl(frame.url)) {
        throw new Error('untrusted sender')
      }
      return handler(...args)
    })
  }
}
