/**
 * The whole surface between the window and the main process. Keep it small:
 * every entry is a deliberate capability the renderer is allowed to ask for.
 * The renderer never receives a stored password, a file path it can write to,
 * or a way to launch anything but our own Chrome smoke test.
 */

import type { DatasetName } from './datasets'

export const IPC = {
  getState: 'app:get-state',
  stateChanged: 'app:state-changed',
  openChromeDownload: 'chrome:open-download',
  chromeSmokeTest: 'chrome:smoke-test',
  saveCredentials: 'credentials:save',
  clearCredentials: 'credentials:clear',
} as const

export type ChromeStatus =
  | { found: true; path: string }
  | { found: false; downloadUrl: string }

export interface AppState {
  appVersion: string
  platform: string
  chrome: ChromeStatus
  /** True while the Chrome we launched is still open. */
  chromeRunning: boolean
  /** False when the OS keychain cannot protect secrets (for example, Linux with no keyring). */
  secureStorageAvailable: boolean
  credentials: { saved: false } | { saved: true; usn: string }
  /** When each data set was last stored on this computer (ISO time), or null. */
  stored: Record<DatasetName, string | null>
}

export type ActionResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; error: ActionError; message: string }

export type ActionError =
  | 'invalid_input'
  | 'chrome_not_installed'
  | 'chrome_already_running'
  | 'chrome_launch_failed'
  | 'secure_storage_unavailable'
  | 'failed'

export interface SmokeTestInfo {
  chromeVersion: string
  url: string
}

export interface CredentialsInput {
  usn: string
  password: string
}

/** What `window.desktop` offers the renderer. */
export interface DesktopApi {
  getState(): Promise<AppState>
  onStateChanged(listener: (state: AppState) => void): () => void
  openChromeDownload(): Promise<void>
  chromeSmokeTest(): Promise<ActionResult<SmokeTestInfo>>
  saveCredentials(input: CredentialsInput): Promise<ActionResult>
  clearCredentials(): Promise<ActionResult>
}
