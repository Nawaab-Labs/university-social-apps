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

/** The body, before `schema_version`, `scraped_at` and `client` are added. */
export interface PushParts {
  academics?: ReturnType<typeof mapAcademics>
  academic_history?: ReturnType<typeof mapAcademicHistory>
}

const text = (value: unknown): string => (typeof value === 'string' ? value : String(value ?? ''))
const nullableText = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const nullableNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : [])

export function mapAcademics(value: Academics) {
  return {
    courses: list<Academics['courses'][number]>(value.courses).map((course) => ({
      course_code: text(course.course_code),
      sem_id: nullableNumber(course.sem_id),
      // A section the library did not read stays out (the server then keeps what it already has).
      ...(course.attendance
        ? {
            attendance: {
              percentage: nullableNumber(course.attendance.percentage),
              total_present: nullableNumber(course.attendance.total_present),
              total_absent: nullableNumber(course.attendance.total_absent),
              still_to_go: nullableNumber(course.attendance.still_to_go),
              records: list<NonNullable<Academics['courses'][number]['attendance']>['records'][number]>(course.attendance.records).map((record) => ({
                date: text(record.date),
                time_slot: nullableText(record.time_slot),
                status: text(record.status),
              })),
            },
          }
        : {}),
      ...(course.cie
        ? {
            cie: list<NonNullable<Academics['courses'][number]['cie']>[number]>(course.cie).map((mark) => ({
              component: text(mark.component),
              marks_obtained: text(mark.marks_obtained),
              marks_max: nullableText(mark.marks_max),
            })),
          }
        : {}),
    })),
  }
}

export function mapAcademicHistory(value: AcademicHistory) {
  return {
    cumulative: {
      credits_earned: nullableNumber(value.cumulative?.credits_earned),
      credits_remaining: nullableNumber(value.cumulative?.credits_remaining),
      cgpa: nullableNumber(value.cumulative?.cgpa),
    },
    backlogs: list<AcademicHistory['backlogs'][number]>(value.backlogs).map((backlog) => ({
      course_code: nullableText(backlog.course_code),
      course_kind: backlog.course_kind === 'theory' || backlog.course_kind === 'practical' ? backlog.course_kind : null,
      course_name: nullableText(backlog.course_name),
      credits: nullableNumber(backlog.credits),
      attempts: nullableNumber(backlog.attempts),
    })),
    backlog_credits: nullableNumber(value.backlog_credits),
    semesters: list<AcademicHistory['semesters'][number]>(value.semesters).map((session) => ({
      term: text(session.term),
      parity: session.parity === 'odd' || session.parity === 'even' ? session.parity : null,
      supplementary: session.supplementary === true,
      year: nullableNumber(session.year),
      month: nullableNumber(session.month),
      credits_registered: nullableNumber(session.credits_registered),
      credits_earned: nullableNumber(session.credits_earned),
      sgpa: nullableNumber(session.sgpa),
      cgpa: nullableNumber(session.cgpa),
      courses: list<AcademicHistory['semesters'][number]['courses'][number]>(session.courses).map((course) => ({
        course_code: text(course.course_code),
        course_name: nullableText(course.course_name),
        credits_registered: nullableNumber(course.credits_registered),
        credits_earned: nullableNumber(course.credits_earned),
        gpa: nullableNumber(course.gpa),
        grade: nullableText(course.grade),
        audited: course.audited === true,
      })),
    })),
    portal_updated_on: nullableText(value.portal_updated_on),
  }
}

/** The mapped parts for the data sets that were chosen and are stored. */
export function buildParts(
  selection: readonly PushableDataset[],
  data: { academics?: Academics | null; academic_history?: AcademicHistory | null },
): PushParts {
  const parts: PushParts = {}
  if (selection.includes('academics') && data.academics) parts.academics = mapAcademics(data.academics)
  if (selection.includes('academic_history') && data.academic_history) parts.academic_history = mapAcademicHistory(data.academic_history)
  return parts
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
