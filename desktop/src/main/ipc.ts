import { ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { DATASET_NAMES } from '../shared/datasets'
import { ChromeNotInstalledError } from './scraper/errors'
import {
  IPC,
  type ActionError,
  type ActionResult,
  type AppState,
  type SmokeTestInfo,
} from '../shared/ipc'
import { CHROME_DOWNLOAD_URL, findChrome } from './chrome'
import { ChromeAlreadyRunningError, type ChromeSession } from './chromeSession'
import { CredentialVault, InvalidCredentialsError } from './credentials'
import { SecureStorageDecryptError, SecureStorageUnavailableError, type Cipher } from './secureStorage'
import type { ResultStore } from './resultStore'
import { isTrustedUrl } from './window'

export interface IpcDeps {
  appVersion: string
  cipher: Cipher
  vault: CredentialVault
  store: ResultStore
  chrome: ChromeSession
}

function fail(error: ActionError, message: string): { ok: false; error: ActionError; message: string } {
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
  const stored: AppState['stored'] = { academics: null, academic_history: null }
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
  }
}

/** Register every handler. Each one refuses callers that are not our own page. */
export function registerIpc(deps: IpcDeps, broadcast: () => void): void {
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => Promise<R>) =>
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (!isTrustedUrl(event.senderFrame?.url)) throw new Error('untrusted sender')
      return fn(...(args as A))
    })

  handle(IPC.getState, () => buildState(deps))

  handle(IPC.openChromeDownload, async () => {
    // A fixed URL: the window cannot choose what we open.
    await shell.openExternal(CHROME_DOWNLOAD_URL)
  })

  handle(IPC.chromeSmokeTest, async (): Promise<ActionResult<SmokeTestInfo>> => {
    if (!(await findChrome())) return fail('chrome_not_installed', 'Google Chrome is not installed.')
    try {
      return { ok: true, ...(await deps.chrome.smokeTest()) }
    } catch (error) {
      if (error instanceof ChromeNotInstalledError) return fail('chrome_not_installed', 'Google Chrome is not installed.')
      if (error instanceof ChromeAlreadyRunningError) return fail('chrome_already_running', error.message)
      console.error('chrome smoke test failed:', error instanceof Error ? error.name : 'unknown')
      return fail('chrome_launch_failed', 'Chrome could not be started.')
    }
  })

  handle(IPC.saveCredentials, async (input: unknown): Promise<ActionResult> => {
    try {
      await deps.vault.save(input)
      broadcast()
      return { ok: true }
    } catch (error) {
      if (error instanceof InvalidCredentialsError) {
        return fail('invalid_input', error.field === 'usn' ? 'Enter your USN.' : 'Enter your portal password.')
      }
      if (error instanceof SecureStorageUnavailableError) {
        return fail('secure_storage_unavailable', 'This computer has no keychain to keep the password safely.')
      }
      console.error('saving credentials failed:', error instanceof Error ? error.name : 'unknown')
      return fail('failed', 'Could not save the sign-in.')
    }
  })

  handle(IPC.clearCredentials, async (): Promise<ActionResult> => {
    await deps.vault.clear()
    broadcast()
    return { ok: true }
  })
}
