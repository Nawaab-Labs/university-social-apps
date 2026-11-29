import { ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { rm } from 'node:fs/promises'
import { DATASET_NAMES } from '../shared/datasets'
import {
  IPC,
  type ActionError,
  type ActionResult,
  type AppState,
  type SmokeTestInfo,
  type StoredResults,
} from '../shared/ipc'
import { CHROME_DOWNLOAD_URL, findChrome } from './chrome'
import { ChromeAlreadyRunningError, type ChromeSession } from './chromeSession'
import { CredentialVault, InvalidCredentialsError } from './credentials'
import type { ResultStore } from './resultStore'
import type { ScrapeController } from './scrapeController'
import { ChromeNotInstalledError } from './scraper/errors'
import { SecureStorageDecryptError, SecureStorageUnavailableError, type Cipher } from './secureStorage'
import type { SettingsStore } from './settings'
import { isTrustedUrl } from './window'

export interface IpcDeps {
  appVersion: string
  cipher: Cipher
  vault: CredentialVault
  store: ResultStore
  chrome: ChromeSession
  scrape: ScrapeController
  settings: SettingsStore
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
  return {
    appVersion: deps.appVersion,
    platform: process.platform,
    chrome: chromePath ? { found: true, path: chromePath } : { found: false, downloadUrl: CHROME_DOWNLOAD_URL },
    chromeRunning: deps.chrome.running,
    secureStorageAvailable: secureAvailable,
    credentials,
    stored,
    scrape: deps.scrape.state,
    settings: await deps.settings.get(),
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
      if (deps.scrape.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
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
      if (deps.scrape.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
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

    // "Forget my details": removes the keychain-protected file, and the diagnostic snapshots too, because
    // a failed login's page copy can show the typed USN, date of birth or second factor.
    [IPC.clearCredentials]: async (): Promise<ActionResult> => {
      if (deps.scrape.running) return fail('scrape_running', 'A fetch is running. Cancel it first.')
      await deps.vault.clear()
      await rm(deps.diagnosticsDir, { recursive: true, force: true })
      broadcast()
      return { ok: true }
    },

    [IPC.startScrape]: async (request): Promise<ActionResult> => {
      const feeProfile = typeof request === 'object' && request !== null && (request as { feeProfile?: unknown }).feeProfile === true
      return deps.scrape.start({ feeProfile })
    },

    [IPC.cancelScrape]: async (): Promise<ActionResult> => deps.scrape.cancel(),

    [IPC.submitSecurityCode]: async (code): Promise<ActionResult> => deps.scrape.submitSecurityCode(code),

    [IPC.getResults]: () => loadResults(deps),

    // "Delete local data": the stored records and any diagnostic snapshots. The saved details stay (see "Forget my details").
    [IPC.deleteLocalData]: async (): Promise<ActionResult> => {
      if (deps.scrape.running) return fail('scrape_running', 'A fetch is running. Cancel it first.')
      await deps.store.clear()
      await rm(deps.diagnosticsDir, { recursive: true, force: true })
      broadcast()
      return { ok: true }
    },

    [IPC.setDiagnostics]: async (on): Promise<ActionResult> => {
      await deps.settings.setDiagnostics(on === true)
      broadcast()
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
