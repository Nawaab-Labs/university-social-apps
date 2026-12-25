/**
 * The whole surface between the window and the main process. Keep it small:
 * every entry is a deliberate capability the renderer is allowed to ask for.
 * The renderer never receives a stored password, DOB or second factor, a file
 * path it can write to, or a way to launch anything but our own Chrome. The
 * main process does the scraping; the window only shows progress, shows the
 * security code image and sends back what the student typed.
 */

import type { DatasetMap, DatasetName, PushableDataset } from './datasets'
import type { LeftOut } from './pushBody'

export const IPC = {
  getState: 'app:get-state',
  stateChanged: 'app:state-changed',
  openChromeDownload: 'chrome:open-download',
  chromeSmokeTest: 'chrome:smoke-test',
  saveCredentials: 'credentials:save',
  clearCredentials: 'credentials:clear',
  saveToKeychain: 'keychain:save',
  startScrape: 'scrape:start',
  cancelScrape: 'scrape:cancel',
  useManualSecurityCode: 'scrape:security-code-manual',
  submitSecurityCode: 'scrape:security-code',
  getResults: 'results:get',
  deleteLocalData: 'results:delete',
  selectScraper: 'scraper:select',
  installScraper: 'scraper:install',
  cancelInstall: 'scraper:cancel-install',
  removeScraper: 'scraper:remove',
  attachFolder: 'scraper:attach-folder',
  approveFolder: 'scraper:approve-folder',
  detachFolder: 'scraper:detach-folder',
  saveScraperDetails: 'scraper:save-details',
  clearScraperDetails: 'scraper:clear-details',
  getScraperResults: 'scraper:get-results',
  exportScraperResults: 'scraper:export-results',
  setDiagnostics: 'settings:set-diagnostics',
  setOcrSettings: 'settings:set-ocr',
  setLocalOcrConsent: 'settings:set-local-ocr-consent',
  signIn: 'account:sign-in',
  cancelSignIn: 'account:cancel-sign-in',
  signOut: 'account:sign-out',
  sendRecords: 'send:records',
  getSendHistory: 'send:get-history',
  checkForUpdate: 'update:check',
  downloadUpdate: 'update:download',
  installUpdate: 'update:install',
  openUpdatePage: 'update:open-page',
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
  /** A `StepId` for MSRIT; for another scraper, one of the stages its manifest names. */
  id: StepId | (string & {})
  state: StepState
  /** For example courses read so far, while `running`. */
  done?: number
  total?: number
}

export type OcrMode = 'automatic' | 'manual'

export type LocalOcrConsent = 'pending' | 'allowed' | 'denied'

export interface OcrSettings {
  mode: OcrMode
  provider: 'bundled' | 'external'
  localConsent: LocalOcrConsent
  /** External provider URL; bundled recognition always uses DEFAULT_OCR_ENDPOINT. */
  endpoint: string
}

/** Consent is changed only through the separate explicit permission action. */
export type OcrSettingsInput = Pick<OcrSettings, 'mode' | 'provider' | 'endpoint'>

export interface LocalOcrState {
  status: 'pending' | 'disabled' | 'starting' | 'ready' | 'error' | 'stopped'
  endpoint: string
  /** Fixed, safe text; helper output and paths never reach the renderer. */
  message: string
}

export const DEFAULT_OCR_ENDPOINT = 'http://127.0.0.1:8765/v1/ocr'
export const OCR_ENDPOINT_GUIDANCE = 'Use HTTPS, or HTTP on localhost, 127.0.0.1 or [::1], without credentials, query or fragment.'

export function normalizeOcrEndpoint(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const endpoint = input.trim()
  if (/[\p{C}\s?#\\]/u.test(endpoint)) return null
  const authority = /^https?:\/\/([^/]+)/i.exec(endpoint)?.[1]
  if (!authority || authority.includes('@')) return null
  try {
    const url = new URL(endpoint)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return url.protocol === 'https:' || (url.protocol === 'http:' && loopback) ? url.href : null
  } catch {
    return null
  }
}

/** An active portal challenge, which may switch from automatic to manual entry. */
export interface SecurityCodePrompt {
  requestId: string
  mode: OcrMode
  reason?: 'unavailable' | 'abstained' | 'rejected'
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
  step: StepProgress['id'] | null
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
      /** Set while the app waits for OCR or the student to enter the code. */
      securityCode: SecurityCodePrompt | null
      cancelling: boolean
    }

export interface AppSettings {
  /** Off unless the student turns it on. When on, the library saves page snapshots (personal data) on this computer. */
  diagnostics: boolean
  /** The data sets ticked at the last send, so the boxes start the same way. Empty until the first send. */
  sendSelection: PushableDataset[]
  ocr: OcrSettings
}

/** The Better University sign-in (DS-04): the student's college Google account. The token itself never reaches the window. */
export interface AccountState {
  /** False in a build made without the Google client, where sign-in cannot start. */
  available: boolean
  user: { email: string; expiresAt: string } | null
  busy: 'signing_in' | 'sending' | null
}

export interface SendState {
  history: { count: number; lastAt: string | null }
}

export type KeychainState = 'ready' | 'refused' | 'unavailable'

/**
 * Updates (DESK-14). The app looks for a newer version on start and once a day, shows what is new,
 * and downloads or installs only after the student clicks.
 */
export type UpdateState =
  /** No updates here: a development run, or a system the app cannot update yet. */
  | { phase: 'off' }
  | {
      phase: 'idle'
      checkedAt: string | null
      checkFailed: boolean
      /** GitHub asked the app to slow down: no checks until this time (ISO). */
      pausedUntil?: string
    }
  | { phase: 'checking' }
  | {
      phase: 'available'
      version: string
      /** The release's "What is new" in plain text; empty when it has none. */
      notes: string
      /** True when the app cannot replace itself (a .deb install): the student gets the release page instead. */
      manual: boolean
      /** Set when a download failed, so the student can try again. */
      error?: string
    }
  | { phase: 'downloading'; version: string; percent: number }
  | { phase: 'ready'; version: string }

/** MSRIT's scraper, built into the app and the only one that may send records (SW-03). */
export const MSRIT_ID = 'msrit'
/** The id used to select the folder the student attached. */
export const FOLDER_ID = 'folder'

export type CollegeStatus = 'built_in' | 'not_ready' | 'not_installed' | 'installed' | 'update'

export interface CollegeOption {
  id: string
  name: string
  status: CollegeStatus
  draft: boolean
  /** Files of it are on this computer, so it can be removed. */
  removable: boolean
}

export interface CredentialFieldSpec {
  key: string
  label: string
  type: 'text' | 'password'
}

export interface ScraperState {
  selected: {
    /** `msrit`, `folder`, or a college's id. */
    id: string
    kind: 'msrit' | 'college' | 'folder'
    name: string
    draft: boolean
    /** The details its manifest asks for. Empty for MSRIT, which has its own form. */
    fields: CredentialFieldSpec[]
    detailsSaved: boolean
    /** Null when it can run; otherwise what to do first. */
    problem: string | null
    /** When its newest result was saved; null for MSRIT, whose results are in `stored`. */
    savedAt: string | null
  }
  colleges: CollegeOption[]
  folder: { name: string; path: string; draft: boolean; changed: boolean } | null
  installing: { id: string; percent: number } | null
}

/** What a scraper other than MSRIT has fetched. Only the two data sets with a schema are shown as tables. */
export interface ScraperResults {
  academics: { savedAt: string; value: DatasetMap['academics'] } | null
  academic_history: { savedAt: string; value: DatasetMap['academic_history'] } | null
  /** Names of further data sets, which are only in the exported file. */
  other: string[]
}

export interface AppState {
  appVersion: string
  platform: string
  chrome: ChromeStatus
  /** True while the Chrome we launched for the smoke test is still open. */
  chromeRunning: boolean
  /** False only when there is no keychain at all (for example, Linux with no keyring). Also true when the keychain was refused. */
  secureStorageAvailable: boolean
  /**
   * `ready`: details and records are kept encrypted. `refused`: the student denied keychain access, so they
   * are kept in memory until the app quits. `unavailable`: nothing can be kept.
   */
  keychain: KeychainState
  credentials: { saved: false } | { saved: true; usn: string }
  /** When each data set was last stored on this computer (ISO time), or null. */
  stored: Record<DatasetName, string | null>
  scrape: ScrapeStatus
  scrapers: ScraperState
  settings: AppSettings
  localOcr: LocalOcrState
  account: AccountState
  send: SendState
  update: UpdateState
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
  | 'keychain_refused'
  | 'no_credentials'
  | 'scrape_running'
  | 'not_running'
  | 'not_present'
  | 'failed'
  // Sign-in and sending (DESK-09)
  | 'sign_in_unavailable'
  | 'sign_in_busy'
  | 'send_busy'
  | 'sign_in_cancelled'
  | 'not_signed_in'
  | 'session_ended'
  | 'switched_off'
  | 'rate_limited'
  | 'network'
  | 'not_college_account'
  | 'sign_up_first'
  | 'window_hidden'
  | 'nothing_selected'
  | 'nothing_to_send'
  | 'data_too_old'
  | 'too_large'
  | 'refused'
  // Updates (DESK-14)
  | 'no_update'
  | 'update_busy'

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

export interface SendRequest {
  /** The data sets the student ticked. Only DS-03's two are accepted; the main process checks. */
  datasets: PushableDataset[]
}

/** One thing the server did not store, with the reason in plain words. */
export interface SendRejection {
  kind: 'course' | 'academic_history'
  /** The course's own code, for a course. */
  courseCode: string | null
  /** The server's reason code. */
  reason: string
  message: string
}

/** What the server answered to a send, for showing once. Not kept. */
export interface SendOutcome {
  receivedAt: string
  datasets: PushableDataset[]
  /** Course codes the server stored. */
  storedCourses: string[]
  historyStored: boolean
  rejected: SendRejection[]
  /** Fields the server did not accept and dropped (names only). */
  droppedFields: string[]
  /** What the app itself left out before sending, so one out-of-bounds value would not get all of it refused (counts only). */
  leftOut: LeftOut
}

/**
 * The local record of one send (DESK-09): when, which data sets, how many things were stored
 * and rejected. Counts only, never a value.
 */
export interface SendHistoryEntry {
  /** ISO time. */
  at: string
  datasets: PushableDataset[]
  /** `sent_unreadable`: the server answered 200, and the app could not read what it said. */
  result: 'sent' | 'sent_unreadable' | 'refused'
  coursesStored: number
  historyStored: boolean
  /** Courses and history parts the server skipped. */
  rejected: number
  droppedFields: number
  /** Rows and values the app left out before sending (the total of the counts shown after a send). */
  leftOut: number
  /** For `refused`: the server's error code. */
  refusal?: string
}

/** What `window.desktop` offers the renderer. */
export interface DesktopApi {
  getState(): Promise<AppState>
  onStateChanged(listener: (state: AppState) => void): () => void
  openChromeDownload(): Promise<void>
  chromeSmokeTest(): Promise<ActionResult<SmokeTestInfo>>
  saveCredentials(input: CredentialsInput): Promise<ActionResult>
  clearCredentials(): Promise<ActionResult>
  /** After a refusal: ask the keychain again and, if it agrees, keep this run's details and records on disk. */
  saveToKeychain(): Promise<ActionResult>
  startScrape(request: ScrapeRequest): Promise<ActionResult>
  cancelScrape(): Promise<ActionResult>
  useManualSecurityCode(requestId: string): Promise<ActionResult>
  submitSecurityCode(code: string, requestId: string): Promise<ActionResult>
  getResults(): Promise<StoredResults>
  deleteLocalData(): Promise<ActionResult>
  /** Choose which scraper "Fetch my records" uses. */
  selectScraper(id: string): Promise<ActionResult>
  installScraper(id: string): Promise<ActionResult>
  cancelInstall(): Promise<ActionResult>
  removeScraper(id: string): Promise<ActionResult>
  /** The main process shows the folder picker and the consent; the window never names a path. */
  attachFolder(): Promise<ActionResult>
  approveFolder(): Promise<ActionResult>
  detachFolder(): Promise<ActionResult>
  saveScraperDetails(id: string, values: Record<string, string>): Promise<ActionResult>
  clearScraperDetails(): Promise<ActionResult>
  getScraperResults(): Promise<ScraperResults | null>
  exportScraperResults(): Promise<ActionResult>
  setDiagnostics(on: boolean): Promise<ActionResult>
  setOcrSettings(options: OcrSettingsInput): Promise<ActionResult>
  setLocalOcrConsent(allowed: boolean): Promise<ActionResult>
  signIn(): Promise<ActionResult>
  cancelSignIn(): Promise<ActionResult>
  signOut(): Promise<ActionResult<{ serverNotified: boolean }>>
  sendRecords(request: SendRequest): Promise<ActionResult<{ outcome: SendOutcome }>>
  getSendHistory(): Promise<SendHistoryEntry[]>
  /** `note` is set when the app reused a check made a moment ago instead of asking again. */
  checkForUpdate(): Promise<ActionResult<{ note?: string }>>
  downloadUpdate(): Promise<ActionResult>
  installUpdate(): Promise<ActionResult>
  openUpdatePage(): Promise<ActionResult>
}
