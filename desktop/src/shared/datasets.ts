/**
 * Shapes of the data sets the desktop app keeps (the first two may later be pushed)
 * (docs/design/desktop-scraper.md DS-03 in Nawaab-Labs/better-university).
 * They mirror the PUBLIC-05 JSON Schemas `academics` and `academic-history`.
 * Neither can name a student: no USN, name, email, mobile, DOB or photo.
 */

export type DatasetName = 'academics' | 'academic_history' | 'fee_profile'

/** `fee_profile` is kept on this computer only, and only when the student ticks it (DS-03). It is never sent. */
export const DATASET_NAMES: readonly DatasetName[] = ['academics', 'academic_history', 'fee_profile']

/**
 * The only data sets that may be sent (DS-03). Everything else the app reads (the fee profile, and what the
 * library reads for its own login) stays on this computer, and no code path may add to this list by accident.
 */
export const PUSHABLE_DATASETS = ['academics', 'academic_history'] as const
export type PushableDataset = (typeof PUSHABLE_DATASETS)[number]

export function isPushableDataset(value: unknown): value is PushableDataset {
  return typeof value === 'string' && (PUSHABLE_DATASETS as readonly string[]).includes(value)
}

export function isDatasetName(value: unknown): value is DatasetName {
  return typeof value === 'string' && (DATASET_NAMES as readonly string[]).includes(value)
}

export interface AttendanceRecord {
  /** YYYY-MM-DD */
  date: string
  time_slot: string | null
  /** Present or absent, in whatever case the portal used. */
  status: string
}

export interface CourseAttendance {
  percentage: number | null
  total_present: number | null
  total_absent: number | null
  still_to_go: number | null
  records: AttendanceRecord[]
}

export interface CieMark {
  component: string
  marks_obtained: string
  marks_max: string | null
}

export interface CourseAcademics {
  course_code: string
  sem_id: number | null
  attendance?: CourseAttendance
  cie?: CieMark[]
}

export interface Academics {
  courses: CourseAcademics[]
}

export interface SessionCourse {
  course_code: string
  course_name: string | null
  credits_registered: number | null
  credits_earned: number | null
  gpa: number | null
  grade: string | null
  audited: boolean
}

export interface ExamSession {
  term: string
  parity: 'odd' | 'even' | null
  supplementary: boolean
  year: number | null
  month: number | null
  credits_registered: number | null
  credits_earned: number | null
  sgpa: number | null
  cgpa: number | null
  courses: SessionCourse[]
}

export interface Backlog {
  course_code: string | null
  course_kind: 'theory' | 'practical' | null
  course_name: string | null
  credits: number | null
  attempts: number | null
}

export interface AcademicHistory {
  cumulative: {
    credits_earned: number | null
    credits_remaining: number | null
    cgpa: number | null
  }
  backlogs: Backlog[]
  backlog_credits: number | null
  semesters: ExamSession[]
  /** The portal's own `Last Updated On` stamp, YYYY-MM-DD. */
  portal_updated_on: string | null
}

/** The portal's "Student Basic Details" block. Personal data (email, mobile): local only. */
export interface FeeProfile {
  email: string | null
  mobile: string | null
  quota: string | null
  category_claimed: string | null
  category_alloted: string | null
  course_full: string | null
  batch: string | null
}

export interface DatasetMap {
  academics: Academics
  academic_history: AcademicHistory
  fee_profile: FeeProfile
}
