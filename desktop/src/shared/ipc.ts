/**
 * The whole surface between the window and the main process. Keep it small:
 * every entry is a deliberate capability the renderer is allowed to ask for.
 * The renderer never receives a stored password, DOB or second factor, a file
 * path it can write to, or a way to launch anything but our own Chrome. The
 * main process does the scraping; the window only shows progress, shows the
 * security code image and sends back what the student typed.
 */

import type { DatasetMap, DatasetName } from './datasets'

export const IPC = {
  getState: 'app:get-state',
  stateChanged: 'app:state-changed',
  openChromeDownload: 'chrome:open-download',
  chromeSmokeTest: 'chrome:smoke-test',
  saveCredentials: 'credentials:save',
  clearCredentials: 'credentials:clear',
  startScrape: 'scrape:start',
  cancelScrape: 'scrape:cancel',
  submitSecurityCode: 'scrape:security-code',
  getResults: 'results:get',
  deleteLocalData: 'results:delete',
  setDiagnostics: 'settings:set-diagnostics',
} as const

export type ChromeStatus =
  | { found: true; path: string }
  | { found: false; downloadUrl: string }

/** The stages this app asks the library for (DS-03: the first two may later be sent, the third never). */
export type ScrapeStageId = 'fee_profile' | 'academics' | 'academic_history'

/** What the stage list shows; `login` is the first step and is not a data set. */
export type StepId = 'login' | ScrapeStageId

export type StepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export interface StepProgress {
  id: StepId
  state: StepState
  /** For example courses read so far, while `running`. */
  done?: number
  total?: number
}

/** The portal's own code image, for the student to read and type. */
export interface SecurityCodePrompt {
  /** Base64 of the image (never logged). */
  imageBase64: string
  mime: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  /** 1-based; above 1 means the portal did not accept the previous code. */
  attempt: number
  maxAttempts: number
  /** When the app stops waiting (ISO time). */
  expiresAt: string
}

export type ScrapeOutcome = 'ok' | 'partial' | 'failed' | 'cancelled'

/** What the student should do next, when the app can tell. */
export type ScrapeNeeds = 'chrome' | 'details' | null

export interface ScrapeIssue {
  step: StepId | null
  message: string
  /** The library's own code and message. Only set when the student turned diagnostics on. */
  detail?: string
}

export interface LastScrape {
  outcome: ScrapeOutcome
  /** ISO time the run ended. */
  finishedAt: string
  summary: string
  issues: ScrapeIssue[]
  needs: ScrapeNeeds
  steps: StepProgress[]
}

export type ScrapeStatus =
  | { phase: 'idle'; last: LastScrape | null }
  | {
      phase: 'running'
      steps: StepProgress[]
      /** Set while the app waits for the student to type the code. */
      securityCode: SecurityCodePrompt | null
      cancelling: boolean
    }

export interface AppSettings {
  /** Off unless the student turns it on. When on, the library saves page snapshots (personal data) on this computer. */
  diagnostics: boolean
}

export interface AppState {
  appVersion: string
  platform: string
  chrome: ChromeStatus
  /** True while the Chrome we launched for the smoke test is still open. */
  chromeRunning: boolean
  /** False when the OS keychain cannot protect secrets (for example, Linux with no keyring). */
  secureStorageAvailable: boolean
  credentials: { saved: false } | { saved: true; usn: string }
  /** When each data set was last stored on this computer (ISO time), or null. */
  stored: Record<DatasetName, string | null>
  scrape: ScrapeStatus
  settings: AppSettings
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
  | 'no_credentials'
  | 'scrape_running'
  | 'not_running'
  | 'not_present'
  | 'failed'

export interface SmokeTestInfo {
  chromeVersion: string
  url: string
}

export type SecondFactorType = 'father_mobile' | 'mother_mobile' | 'abc_id'

/** What the first-run screen collects. Sent once to the main process, never read back by the window. */
export interface CredentialsInput {
  usn: string
  dob: { dd: string; mm: string; yyyy: string }
  secondFactor: { type: SecondFactorType; value: string }
}

export interface ScrapeRequest {
  /** Also read the fee profile (email, mobile, quota). Local only. */
  feeProfile: boolean
}

/** The stored results, for showing in the window. Each is null if never fetched. */
export interface StoredResults {
  academics: { savedAt: string; value: DatasetMap['academics'] } | null
  academic_history: { savedAt: string; value: DatasetMap['academic_history'] } | null
  fee_profile: { savedAt: string; value: DatasetMap['fee_profile'] } | null
}

/** What `window.desktop` offers the renderer. */
export interface DesktopApi {
  getState(): Promise<AppState>
  onStateChanged(listener: (state: AppState) => void): () => void
  openChromeDownload(): Promise<void>
  chromeSmokeTest(): Promise<ActionResult<SmokeTestInfo>>
  saveCredentials(input: CredentialsInput): Promise<ActionResult>
  clearCredentials(): Promise<ActionResult>
  startScrape(request: ScrapeRequest): Promise<ActionResult>
  cancelScrape(): Promise<ActionResult>
  submitSecurityCode(code: string): Promise<ActionResult>
  getResults(): Promise<StoredResults>
  deleteLocalData(): Promise<ActionResult>
  setDiagnostics(on: boolean): Promise<ActionResult>
}
