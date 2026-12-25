/** Shapes shared by the managed-mode modules. The server's worker API defines them. */

export interface Dob { dd: string; mm: string; yyyy: string }
export interface SecondFactor { type: string; value: string }
export type Log = (level: 'INFO' | 'WARN' | 'ERROR', message: string, details?: unknown) => void

/** What a child stage tells the worker that started it. */
export type StageSignal =
  | 'awaiting_code'
  | 'code_done'
  | 'awaiting_session'
  | 'session_done'
  | 'rate_limited'
  | 'unreachable'
  | 'identity_blocked'

export interface PipelineJob {
  id: string
  kind: string
  usn: string
  dob_dd: string
  dob_mm: string
  dob_yyyy: string
  second_factor_type: string
  second_factor_value: string
  attempts?: number
  email_verification_required?: boolean
  force_refresh?: boolean
}

export interface JobReply {
  ok?: boolean
  lease_expires_at?: string
  first_load_jobs?: { id: string; kind: string; attempt: number }[]
}

export interface Course {
  code: string
  name: string
  courseId?: string | number | undefined
  secId?: string | number | undefined
  semId?: string | number | null | undefined
  attendance?: unknown
  attLink?: string | null | undefined
  cieLink?: string | null | undefined
}
