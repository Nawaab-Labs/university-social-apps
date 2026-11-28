import type { Academics, AcademicHistory } from '../../shared/datasets'

/**
 * The library seam: the shape of the `msrit-scraper` package as proposed in
 * the PUBLIC-02 inventory, section 4. Names are proposals until the package
 * is published; DESK-08 swaps the stub for the real thing behind this file.
 */

/** Stages the library can read. The desktop app only pushes the first two (DS-03). */
export type StageName =
  | 'academics'
  | 'academic_history'
  | 'dashboard'
  | 'fee_profile'
  | 'timetable'
  | 'coe'
  | 'photo'

export interface SecurityCodeChallenge {
  /** The portal's code image, base64. */
  imageBase64: string
  mime: string
  /** 1-based; the portal allows a few wrong tries. */
  attempt: number
}

/** Resolves to what the student typed. Rejects or throws to give up. */
export type SecurityCodeProvider = (challenge: SecurityCodeChallenge) => Promise<string>

export interface PortalCredentials {
  usn: string
  password: string
}

export interface SessionOptions {
  credentials: PortalCredentials
  /** How to start the browser. The app always drives the student's own Chrome. */
  launch?: { channel?: 'chrome'; headless?: boolean }
  onSecurityCode: SecurityCodeProvider
  securityCode?: { maxAttempts?: number }
  /** Off unless the student turns diagnostics on (DS-08). */
  diagnosticsDir?: string
  log?: (level: 'debug' | 'info' | 'warn' | 'error', message: string) => void
  signal?: AbortSignal
}

export interface ScrapeError {
  stage: StageName | null
  /** A stable `ScraperError.code`, or `stage_not_supported`. */
  code: string
  message: string
}

export interface ScrapeResult {
  schema_version: 1
  academics?: Academics
  academic_history?: AcademicHistory
  /** One stage failing does not discard the others. */
  errors: ScrapeError[]
}

export interface ScrapeOptions extends SessionOptions {
  stages: StageName[]
  onStage?: (stage: StageName, state: 'started' | 'done' | 'failed') => void
  onProgress?: (done: number, total: number) => void
}

/** One login, then the read methods. */
export interface PortalSession {
  open(): Promise<void>
  login(): Promise<void>
  readAcademics(): Promise<Academics>
  readAcademicHistory(): Promise<AcademicHistory>
  close(): Promise<void>
}

export interface ScraperLibrary {
  createSession(options: SessionOptions): PortalSession
  /** One login, every wanted stage in that session. */
  scrape(options: ScrapeOptions): Promise<ScrapeResult>
}
