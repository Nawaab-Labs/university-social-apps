/** Posts scraped data through the worker API. These never touch a page, only parsed data. */
import msrit, { type AcademicData, type FeeProfile } from 'msrit-scraper'
import type { WorkerApi } from './api.js'
import type { Course, Dob, SecondFactor } from './types.js'

const { deptCodeFromUsn, normalizeCieMarks, normalizeAttendanceRecords } = msrit

type Body = Record<string, unknown>

function courseMetadataPayload(course: Course) {
  return {
    courses: [{ code: course.code, name: course.name, course_id: course.courseId, sec_id: course.secId, sem_id: course.semId }],
  }
}

const courseKey = (course: Course) => `${course.code}_${course.semId || 'default'}`

/** One course's summary, records and CIE marks as a single /results payload. */
function courseAcademicsPayload(course: Course, { summary, records, cieMarks, attendanceRead = false, cieRead = false }: AcademicData): Body {
  return {
    // Only verified sections may replace data; a missing link is an omitted section.
    ...((attendanceRead || cieRead) ? { complete_academics_for: [{
      course_code: course.code, sem_id: course.semId ?? null,
      ...(attendanceRead ? { attendance: true } : {}), ...(cieRead ? { cie: true } : {}),
    }] } : {}),
    ...courseMetadataPayload(course),
    ...(summary ? { summaries: [{
      course_code: course.code,
      sem_id: course.semId ?? null,
      percentage: summary.percentage,
      total_present: summary.totalPresent,
      total_absent: summary.totalAbsent,
      still_to_go: summary.stillToGo,
    }] } : {}),
    ...(records ? { records: normalizeAttendanceRecords(records, course) } : {}),
    ...(cieMarks ? { cie_marks: normalizeCieMarks(cieMarks, course) } : {}),
  }
}

export function createResults(api: WorkerApi) {
  async function upsertUser(usn: string, { name, program, semester, section, dob, secondFactor }: {
    name?: unknown; program?: unknown; semester?: unknown; section?: unknown; dob: Dob; secondFactor: SecondFactor
  }): Promise<string> {
    const deptCode = deptCodeFromUsn(usn)
    const normalizedUsn = usn.toUpperCase().trim()
    await api.postResults({
      usn: normalizedUsn,
      student: {
        ...Object.fromEntries(Object.entries({ name, program, semester, section }).filter(([, value]) => value != null)),
        dob_dd: dob.dd.trim(),
        dob_mm: dob.mm.trim(),
        dob_yyyy: dob.yyyy.trim(),
        second_factor_type: secondFactor.type.trim(),
        second_factor_value: secondFactor.value.trim(),
      },
      ...(deptCode ? { department_code: { code: deptCode.toUpperCase() } } : {}),
    })
    return normalizedUsn
  }

  async function upsertCourse(usn: string, course: Course): Promise<string> {
    await api.postResults({ usn: usn.toUpperCase().trim(), ...courseMetadataPayload(course) })
    return courseKey(course)
  }

  /** Bootstrap metadata goes through the course-only batch route, six at a time. */
  async function saveBootstrapCourses(usn: string, courses: Course[], { jobId, batchedCourseResults = false }: { jobId?: string; batchedCourseResults?: unknown } = {}): Promise<void> {
    for (let offset = 0; offset < courses.length; offset += 6) {
      const chunk = courses.slice(offset, offset + 6)
      if (batchedCourseResults === true) {
        let reply: Awaited<ReturnType<WorkerApi['postResultsBatch']>> | undefined
        try {
          reply = await api.postResultsBatch({
            usn, ...(jobId ? { job_id: jobId } : {}), courses: chunk.map(courseMetadataPayload),
          })
        } catch (error) {
          const status = (error as { status?: number }).status
          if (status === undefined || ![404, 405, 503].includes(status)) throw error
          // Unsupported route: single posts for the rest of this run.
          batchedCourseResults = false
        }
        if (batchedCourseResults === true) {
          for (const [index, course] of chunk.entries()) {
            const outcome = reply?.results?.[index]
            if (outcome?.ok !== true || outcome.code !== course.code || outcome.id !== courseKey(course)) {
              throw new Error('Bootstrap course result save failed or invalid batch acknowledgment')
            }
          }
          continue
        }
      }
      for (const course of chunk) await upsertCourse(usn, course)
    }
  }

  async function pruneStaleCourses(usn: string, seenCourseIds: string[]): Promise<number> {
    const out = await api.postResults({ usn, prune_to_course_keys: seenCourseIds })
    return out.pruned || 0
  }

  async function saveCourseAcademics(usn: string, course: Course, data: AcademicData): Promise<string> {
    await api.postResults({ usn, ...courseAcademicsPayload(course, data) })
    return courseKey(course)
  }

  async function saveFeeProfile(usn: string, profile: FeeProfile): Promise<void> {
    await api.postResults({
      usn,
      student: {
        email: profile.email || null,
        mobile: profile.mobile || null,
        quota: profile.quota || null,
        category_claimed: profile.categoryClaimed || null,
        category_alloted: profile.categoryAlloted || null,
        course_full: profile.courseFull || null,
        batch: profile.batch || null,
      },
    })
  }

  /** Hands the raw photo to the server, which stores it. Returns the server's short outcome. */
  async function saveMugshot(usn: string, rawBuffer: Buffer | null | undefined): Promise<string> {
    if (!rawBuffer) return 'no photo element found, skipped'
    const { outcome } = await api.postMugshot(usn, rawBuffer)
    return outcome
  }

  return {
    deptCodeFromUsn,
    upsertUser,
    upsertCourse,
    saveBootstrapCourses,
    pruneStaleCourses,
    saveCourseAcademics,
    courseAcademicsPayload,
    saveCourseAcademicsBatch: (usn: string, jobId: string | undefined, courses: Body[]) =>
      api.postResultsBatch({ usn, ...(jobId ? { job_id: jobId } : {}), courses }),
    saveFeeProfile,
    saveMugshot,
  }
}

export type Results = ReturnType<typeof createResults>
