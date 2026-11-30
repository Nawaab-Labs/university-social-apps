/**
 * What a send contains: the stored records mapped to the body of
 * `POST /api/v1/desktop/academics` (DS-05), field for field.
 *
 * The server refuses any identity field anywhere in the body and drops fields
 * it does not know, so each shape here is built from a list of the fields the
 * server's schema has, not by copying whatever was stored. A new field the
 * library adds later is therefore never sent until someone adds it here. Pure
 * and free of Electron, so the window shows the very same counts it will send.
 */

import type { AcademicHistory, Academics, PushableDataset } from './datasets'

/** The server's limits (its `academicsPush.ts`), mirrored so a send is not made only to be refused. */
export const MAX_PUSH_BYTES = 900 * 1024
export const MAX_SCRAPED_AT_AGE_MS = 7 * 24 * 3600 * 1000

/** The server's list and string bounds. One value over any of them gets the whole send refused with 422 `schema_invalid`. */
const LIMITS = {
  courses: 50,
  attendanceRows: 2000,
  cieRows: 50,
  sessions: 30,
  sessionCourses: 40,
  backlogs: 100,
} as const

/**
 * What the app left out of a send so the server would not refuse all of it for one bad value. Counts only, never a
 * value: rows and records dropped (a required value missing or out of bounds, or more than the server takes), and
 * single values set to "unknown" (null) because they were out of bounds where the server allows null.
 */
export interface LeftOut {
  courses: number
  attendanceRows: number
  cieRows: number
  sessions: number
  sessionCourses: number
  backlogs: number
  valuesCleared: number
}

export function emptyLeftOut(): LeftOut {
  return { courses: 0, attendanceRows: 0, cieRows: 0, sessions: 0, sessionCourses: 0, backlogs: 0, valuesCleared: 0 }
}

export function leftOutTotal(left: LeftOut): number {
  return left.courses + left.attendanceRows + left.cieRows + left.sessions + left.sessionCourses + left.backlogs + left.valuesCleared
}

/** "3 attendance entries", for each kind that has any. */
export function describeLeftOut(left: LeftOut): string[] {
  const plural = (count: number, one: string, many: string): string[] => (count > 0 ? [`${count} ${count === 1 ? one : many}`] : [])
  return [
    ...plural(left.courses, 'course', 'courses'),
    ...plural(left.attendanceRows, 'attendance entry', 'attendance entries'),
    ...plural(left.cieRows, 'CIE mark', 'CIE marks'),
    ...plural(left.sessions, 'exam session', 'exam sessions'),
    ...plural(left.sessionCourses, 'course result', 'course results'),
    ...plural(left.backlogs, 'backlog', 'backlogs'),
    ...plural(left.valuesCleared, 'single value', 'single values'),
  ]
}

/** The body, before `schema_version`, `scraped_at` and `client` are added. */
export interface PushParts {
  academics?: ReturnType<typeof mapAcademics>
  academic_history?: ReturnType<typeof mapAcademicHistory>
}

const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : [])

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
}

/** Narrows rows and values to what the server's schema takes, counting what it had to leave out. */
class Cleaner {
  constructor(readonly left: LeftOut) {}

  /** A string the schema requires (not null) of 1 to `max` characters; undefined when it is not one. */
  required(value: unknown, max: number): string | undefined {
    return typeof value === 'string' && value.length >= 1 && value.length <= max ? value : undefined
  }

  /** A nullable string of 1 to `max` characters. Empty becomes null (nothing there); anything else out of bounds becomes null and is counted. */
  nullableText(value: unknown, max: number): string | null {
    if (value === null || value === undefined || value === '') return null
    if (typeof value === 'string' && value.length <= max) return value
    this.left.valuesCleared++
    return null
  }

  /** A number within bounds, or null (counted when a value was there). */
  number(value: unknown, min: number, max: number, integer = false): number | null {
    if (value === null || value === undefined) return null
    if (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value))) return value
    this.left.valuesCleared++
    return null
  }

  oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
    if (value === null || value === undefined) return null
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
    this.left.valuesCleared++
    return null
  }

  date(value: unknown): string | null {
    if (value === null || value === undefined || value === '') return null
    if (validDate(value)) return value
    this.left.valuesCleared++
    return null
  }

  /** Rows that survived cleaning, cut to the server's limit; the cut ones are counted under `kind`. */
  cap<T>(rows: T[], limit: number, kind: keyof LeftOut): T[] {
    if (rows.length > limit) this.left[kind] += rows.length - limit
    return rows.slice(0, limit)
  }

  /** Clean every row; a row that cannot be made valid is left out and counted under `kind`. */
  rows<In, Out>(input: unknown, kind: keyof LeftOut, limit: number, clean: (row: In) => Out | undefined): Out[] {
    const kept: Out[] = []
    for (const row of list<In>(input)) {
      const cleaned = typeof row === 'object' && row !== null ? clean(row) : undefined
      if (cleaned === undefined) this.left[kind]++
      else kept.push(cleaned)
    }
    return this.cap(kept, limit, kind)
  }
}

type Course = Academics['courses'][number]
type AttendanceRow = NonNullable<Course['attendance']>['records'][number]
type CieRow = NonNullable<Course['cie']>[number]
type Session = AcademicHistory['semesters'][number]

/**
 * The `academics` part of the body. A course with no usable code, an attendance
 * entry with no real date or a status other than present/absent, and a CIE
 * mark with no component are left out (counted in `left`), as are rows past
 * the server's limits.
 */
export function mapAcademics(value: Academics, left: LeftOut = emptyLeftOut()) {
  const c = new Cleaner(left)
  return {
    courses: c.rows<Course, NonNullable<ReturnType<typeof course>>>(value.courses, 'courses', LIMITS.courses, (row) => course(row)),
  }

  function course(row: Course) {
    const code = c.required(row.course_code, 40)
    if (code === undefined) return undefined
    return {
      course_code: code,
      sem_id: c.number(row.sem_id, 0, Number.MAX_SAFE_INTEGER, true),
      // A section the library did not read stays out (the server then keeps what it already has).
      ...(row.attendance && typeof row.attendance === 'object'
        ? {
            attendance: {
              percentage: c.number(row.attendance.percentage, 0, 100),
              total_present: c.number(row.attendance.total_present, 0, Number.MAX_SAFE_INTEGER, true),
              total_absent: c.number(row.attendance.total_absent, 0, Number.MAX_SAFE_INTEGER, true),
              still_to_go: c.number(row.attendance.still_to_go, 0, Number.MAX_SAFE_INTEGER, true),
              records: c.rows<AttendanceRow, { date: string; time_slot: string | null; status: string }>(row.attendance.records, 'attendanceRows', LIMITS.attendanceRows, (record) =>
                validDate(record.date) && typeof record.status === 'string' && /^(present|absent)$/i.test(record.status)
                  ? { date: record.date, time_slot: c.nullableText(record.time_slot, 40), status: record.status }
                  : undefined,
              ),
            },
          }
        : {}),
      ...(Array.isArray(row.cie)
        ? {
            cie: c.rows<CieRow, { component: string; marks_obtained: string; marks_max: string | null }>(row.cie, 'cieRows', LIMITS.cieRows, (mark) => {
              const component = c.required(mark.component, 100)
              // Marks arrive as text ("18", "AB"); a number is written out as text. Empty is allowed, anything over 40 characters is not.
              const obtained = typeof mark.marks_obtained === 'number' ? String(mark.marks_obtained) : mark.marks_obtained
              if (component === undefined || typeof obtained !== 'string' || obtained.length > 40) return undefined
              return { component, marks_obtained: obtained, marks_max: c.nullableText(mark.marks_max, 40) }
            }),
          }
        : {}),
    }
  }
}

/**
 * The `academic_history` part. A session with no term, a course result with no
 * code, and a backlog are left out only when they cannot be made valid;
 * single out-of-bounds values become null where the server allows it.
 */
export function mapAcademicHistory(value: AcademicHistory, left: LeftOut = emptyLeftOut()) {
  const c = new Cleaner(left)
  return {
    cumulative: {
      credits_earned: c.number(value.cumulative?.credits_earned, 0, 1000),
      credits_remaining: c.number(value.cumulative?.credits_remaining, 0, 1000),
      cgpa: c.number(value.cumulative?.cgpa, 0, 100),
    },
    // A backlog's own code and name may be null on the server, so the row is kept and a bad value cleared; only a non-object row goes.
    backlogs: c.rows<AcademicHistory['backlogs'][number], ReturnType<typeof backlog>>(value.backlogs, 'backlogs', LIMITS.backlogs, (row) => backlog(row)),
    backlog_credits: c.number(value.backlog_credits, 0, 1000),
    semesters: c.rows<Session, NonNullable<ReturnType<typeof session>>>(value.semesters, 'sessions', LIMITS.sessions, (row) => session(row)),
    portal_updated_on: c.date(value.portal_updated_on),
  }

  function backlog(row: AcademicHistory['backlogs'][number]) {
    return {
      course_code: c.nullableText(row.course_code, 40),
      course_kind: c.oneOf(row.course_kind, ['theory', 'practical'] as const),
      course_name: c.nullableText(row.course_name, 200),
      credits: c.number(row.credits, 0, 100),
      attempts: c.number(row.attempts, 0, 50, true),
    }
  }

  function session(row: Session) {
    const term = c.required(row.term, 120)
    if (term === undefined) return undefined
    return {
      term,
      parity: c.oneOf(row.parity, ['odd', 'even'] as const),
      supplementary: row.supplementary === true,
      year: c.number(row.year, 1900, 2200, true),
      month: c.number(row.month, 1, 12, true),
      credits_registered: c.number(row.credits_registered, 0, 500),
      credits_earned: c.number(row.credits_earned, 0, 500),
      sgpa: c.number(row.sgpa, 0, 100),
      cgpa: c.number(row.cgpa, 0, 100),
      courses: c.rows<Session['courses'][number], { course_code: string; course_name: string | null; credits_registered: number | null; credits_earned: number | null; gpa: number | null; grade: string | null; audited: boolean }>(
        row.courses,
        'sessionCourses',
        LIMITS.sessionCourses,
        (result) => {
          const code = c.required(result.course_code, 40)
          if (code === undefined) return undefined
          return {
            course_code: code,
            course_name: c.nullableText(result.course_name, 200),
            credits_registered: c.number(result.credits_registered, 0, 100),
            credits_earned: c.number(result.credits_earned, 0, 100),
            gpa: c.number(result.gpa, 0, 100),
            grade: c.nullableText(result.grade, 10),
            audited: result.audited === true,
          }
        },
      ),
    }
  }
}

/** The mapped parts for the data sets that were chosen and are stored, and what had to be left out. */
export function buildParts(
  selection: readonly PushableDataset[],
  data: { academics?: Academics | null; academic_history?: AcademicHistory | null },
): { parts: PushParts; leftOut: LeftOut } {
  const leftOut = emptyLeftOut()
  const parts: PushParts = {}
  if (selection.includes('academics') && data.academics) parts.academics = mapAcademics(data.academics, leftOut)
  if (selection.includes('academic_history') && data.academic_history) parts.academic_history = mapAcademicHistory(data.academic_history, leftOut)
  return { parts, leftOut }
}

/** Counts of what a send holds, for the "what will be sent" list. Counts and course codes only. */
export interface PushSummary {
  academics: { courses: number; courseCodes: string[]; attendanceRecords: number; cieMarks: number } | null
  academicHistory: { sessions: number; sessionCourses: number; backlogs: number } | null
}

export function summarizeParts(parts: PushParts): PushSummary {
  return {
    academics: parts.academics
      ? {
          courses: parts.academics.courses.length,
          courseCodes: parts.academics.courses.map((course) => course.course_code),
          attendanceRecords: parts.academics.courses.reduce((sum, course) => sum + (course.attendance?.records.length ?? 0), 0),
          cieMarks: parts.academics.courses.reduce((sum, course) => sum + (course.cie?.length ?? 0), 0),
        }
      : null,
    academicHistory: parts.academic_history
      ? {
          sessions: parts.academic_history.semesters.length,
          sessionCourses: parts.academic_history.semesters.reduce((sum, session) => sum + session.courses.length, 0),
          backlogs: parts.academic_history.backlogs.length,
        }
      : null,
  }
}

/** Size of the body as it will go on the wire. */
export function bodyBytes(body: unknown): number {
  return new TextEncoder().encode(JSON.stringify(body)).byteLength
}
