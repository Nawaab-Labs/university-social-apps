// msrit-scraper ships no type declarations. Only what the worker uses is described.
declare module 'msrit-scraper/errors' {
  export class PortalAuthError extends Error {
    constructor(message?: string)
    retryable: boolean
    rateLimited: boolean
  }
  export class PortalCompatibilityError extends Error {
    constructor(message?: string)
    retryable: boolean
    rateLimited: boolean
  }
  export class PortalUnreachableError extends Error {
    constructor(cause?: unknown)
    retryable: boolean
    rateLimited: boolean
  }
  export class PortalIdentityBlockedError extends PortalUnreachableError {}
  export class PortalSecurityCodeError extends Error {
    constructor(reason: 'no_provider' | 'timeout' | 'too_many_wrong' | 'abstained')
    reason: string
    retryable: boolean
    rateLimited: boolean
  }
  export class ChromeNotInstalledError extends Error {
    retryable: boolean
    rateLimited: boolean
  }
  export function asPortalError(error: unknown): Error & { retryable?: boolean; rateLimited?: boolean; mugshotMissing?: boolean; mugshotInfraFailure?: boolean }
}


declare module 'msrit-scraper' {
  export interface PortalCourse {
    code: string
    name: string
    courseId?: string | number
    secId?: string | number
    semId?: string | number | null
    attLink?: string | null
    cieLink?: string | null
  }

  export interface FeeProfile {
    email?: string | null
    mobile?: string | null
    quota?: string | null
    categoryClaimed?: string | null
    categoryAlloted?: string | null
    courseFull?: string | null
    batch?: string | null
  }

  /** What the reader hands over for one course. */
  export interface AcademicData {
    summary?: { percentage: number; totalPresent: number; totalAbsent: number; stillToGo: number } | null
    records?: unknown
    cieMarks?: unknown
    attendanceRead?: boolean
    cieRead?: boolean
  }

  export interface Session {
    login(): Promise<void>
    getDashboard(): Promise<unknown>
    readAcademicSection(kind: string, link: string | null | undefined): Promise<unknown>
    recoverToDashboard(): Promise<void>
    prepareAcademicReader?(): void
  }
  /** The part of a session the academics reader may use. */
  export type AcademicsSession = Pick<Session, 'getDashboard' | 'readAcademicSection' | 'recoverToDashboard'>

  type LogFn = (level: 'INFO' | 'WARN' | 'ERROR', message: string, details?: unknown) => void

  const msrit: {
    readers: {
      readDashboard(session: Session): Promise<{
        courses: PortalCourse[]
        studentName?: string | null
        program?: string | null
        semester?: string | number | null
        section?: string | null
      }>
      readFeeProfile(session: Session): Promise<FeeProfile>
      readPhoto(session: Session): Promise<Buffer | null | undefined>
      readAcademics(session: AcademicsSession, options: {
        log: LogFn
        onStage: (stage: string) => void | Promise<void>
        onCourses: (courses: PortalCourse[]) => void
        onCourse: (course: PortalCourse, data: AcademicData) => Promise<void>
        onCourseError: (course: PortalCourse) => void
      }): Promise<unknown>
      readTimetable(session: Session, options: {
        windowWeeks?: number | undefined
        stopAfterEmptyWeeks?: number | undefined
        onWeek: (scraped: number, total: number) => void
        log: LogFn
      }): Promise<unknown[]>
      readCoeCalendar(session: Session, options: { log: LogFn }): Promise<{
        coe?: { title?: string } & Record<string, unknown>
        events?: unknown[]
        markedDays?: unknown[]
      } | null | undefined>
      readAcademicHistory(session: Session, options: { log: LogFn }): Promise<{
        semesters: unknown[]
        cumulative?: unknown
        backlogs?: unknown
        backlog_credits?: unknown
        portal_updated_on?: unknown
      }>
    }
    createSession(options: Record<string, unknown>): Session
    validateCredentials(input: Record<string, unknown>): unknown
    deptCodeFromUsn(usn: string): string | null | undefined
    normalizeCieMarks(marks: unknown, course: PortalCourse): unknown[]
    normalizeAttendanceRecords(records: unknown, course: PortalCourse): unknown[]
  }
  export default msrit
}
