import type { Session } from 'msrit-scraper'
import type { WorkerApi } from '../api.js'
import type { Dob, Log, SecondFactor } from '../types.js'

export interface PortalSessionOptions {
  usn: string
  dob: Dob
  secondFactor: SecondFactor
  sharedSession?: unknown
  log: Log
  securityCodeRelay?: unknown
  waitHeartbeat?: unknown
}

export type WithPortalSession = <T>(
  opts: PortalSessionOptions,
  fn: (session: Session) => Promise<T>,
) => Promise<{ result: T; rateLimited: boolean }>

/** Reports coarse progress for the job's stage. */
export type OnStage = (stage: string) => void | Promise<void>
export type OnProgress = (scraped: number, total: number) => void | Promise<void>

export interface StageOptions {
  api: WorkerApi
  withPortalSession: WithPortalSession
  usn: string
  dob: Dob
  secondFactor: SecondFactor
  sharedSession?: unknown
  forceRefresh?: boolean
  log?: Log
  onStage?: OnStage
  onProgress?: OnProgress
  securityCodeRelay?: unknown
  waitHeartbeat?: unknown
}
