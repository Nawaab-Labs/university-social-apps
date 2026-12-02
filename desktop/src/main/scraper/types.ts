import type { Academics, AcademicHistory, FeeProfile } from '../../shared/datasets'
import type { PortalCredentials } from '../credentials'

/**
 * The part of the `msrit-scraper` library this app uses, as the library
 * documents it (its README and `src/scrape.js`). The package is plain
 * JavaScript with no type declarations, so this file is the seam: the rest of
 * the app, and the tests, depend on these shapes and never on the package.
 */

/** Stages the app asks for. The library has more; the app reads only these (DS-03). */
export type StageName = 'fee_profile' | 'academics' | 'academic_history'

export interface SecurityCodeRequest {
  /** Base64 of the portal's code image. */
  image: string
  mime: string
  /** 1-based. */
  attempt: number
  maxAttempts: number
  signal?: AbortSignal
}

/** Resolves to the recognized or manually entered code. Reject to end the login. */
export type SecurityCodeProvider = (request: SecurityCodeRequest) => Promise<string>

/** Recognizes only the code image. Null means the provider abstained. */
export type OcrRecognizer = (request: Pick<SecurityCodeRequest, 'image' | 'mime' | 'signal'>) => Promise<string | null>
export type OcrClientFactory = (options: { endpoint: string }) => OcrRecognizer

export interface ScrapeOptions {
  credentials: PortalCredentials
  stages: StageName[]
  /** `false` shows the Chrome window. The app always passes `false` (DS-08). */
  headless: boolean
  onSecurityCode: SecurityCodeProvider
  /** Called as each stage starts; `login` comes first. */
  onStage?: (stage: string) => void
  onProgress?: (progress: { stage: string; done: number; total: number }) => void
  /** Only set when the student turned diagnostics on. */
  diagnosticsDir?: string
  log?: (level: string, message: string) => void
  signal?: AbortSignal
}

/** One entry of `result.errors`: a stable code, never shown to the student as it is. */
export interface ScrapeErrorEntry {
  stage: string
  code: string
  message: string
}

export interface ScrapeResult {
  schema_version: 1
  academics?: Academics
  academic_history?: AcademicHistory
  fee_profile?: FeeProfile
  errors: ScrapeErrorEntry[]
}

/** The `scrape` function of the library. */
export type ScrapeFunction = (options: ScrapeOptions) => Promise<ScrapeResult>
