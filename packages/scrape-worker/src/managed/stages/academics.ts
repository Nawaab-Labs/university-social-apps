/**
 * initial_academics stage: attendance and CIE per course through one login.
 * A single course failure is recorded and the loop continues; stale-course
 * pruning runs only when every course succeeded.
 */
import { performance } from 'node:perf_hooks'
import msrit, { type AcademicData, type AcademicsSession, type PortalCourse } from 'msrit-scraper'
import { createResults } from '../results.js'
import type { Course } from '../types.js'
import type { StageOptions } from './shared.js'

const { readAcademics } = msrit.readers

export interface AcademicsOptions extends StageOptions {
  jobId?: string
  batchedCourseResults?: unknown
}

type SaveOutcome = { id: string; error?: undefined } | { error: Error; id?: undefined }

const BATCH_FALLBACK_STATUSES = [404, 405, 503]

export async function runAcademics({
  api,
  withPortalSession,
  usn,
  jobId,
  batchedCourseResults = false,
  dob,
  secondFactor,
  sharedSession,
  log = () => {},
  onStage = () => {},
  onProgress = () => {},
  securityCodeRelay,
  waitHeartbeat,
}: AcademicsOptions) {
  const results = createResults(api)
  const started = performance.now()
  const timings: Record<string, number> = { login: 0, portal_read: 0, results: 0 }
  const measure = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const start = performance.now()
    try { return await fn() } finally { timings[key] = (timings[key] ?? 0) + performance.now() - start }
  }
  const { result, rateLimited } = await withPortalSession(
    { usn, dob, secondFactor, sharedSession, log, securityCodeRelay, waitHeartbeat },
    async (session) => {
      await onStage('login')
      session.prepareAcademicReader?.()
      await measure('login', () => session.login())

      // What the reader may do with the session; each portal read is timed.
      const timedSession: AcademicsSession = {
        getDashboard: () => measure('portal_read', () => session.getDashboard()),
        readAcademicSection: (kind, link) => measure('portal_read', () => session.readAcademicSection(kind, link)),
        recoverToDashboard: () => session.recoverToDashboard(),
      }
      let courses: PortalCourse[] = []
      let scraped = 0
      const failures: string[] = []
      const seenCourseIds: string[] = []
      let pendingSave: { course: PortalCourse; promise: Promise<SaveOutcome> } | null = null
      const accountForSave = async (course: PortalCourse, outcome: SaveOutcome) => {
        if (outcome.error) {
          failures.push(course.code)
          log('ERROR', `Course ${course.code} results failed: ${outcome.error.message}`)
          return
        }
        seenCourseIds.push(outcome.id)
        scraped++
        if (scraped % 5 === 0) await onProgress(scraped, courses.length)
      }
      const saveSingle = (course: PortalCourse, data: AcademicData): Promise<SaveOutcome> =>
        measure('results', () => results.saveCourseAcademics(usn, course as Course, data))
          .then((id): SaveOutcome => ({ id }), (error: unknown): SaveOutcome => ({ error: error as Error }))
      const finishSave = async () => {
        if (!pendingSave) return
        const { course, promise } = pendingSave
        pendingSave = null
        await accountForSave(course, await promise)
      }
      const queued: { course: PortalCourse; data: AcademicData; payload: Record<string, unknown> }[] = []
      const flushBatch = async () => {
        if (!queued.length) return
        const batch = queued.splice(0)
        let reply: { results?: { ok?: boolean; code?: string; id?: string; error?: string }[] } | null | undefined
        try {
          reply = await measure('results', () => results.saveCourseAcademicsBatch(usn, jobId, batch.map((item) => item.payload)))
        } catch (error) {
          const status = (error as { status?: number }).status
          if (status !== undefined && BATCH_FALLBACK_STATUSES.includes(status)) {
            // Compatibility fallback: single posts for the rest of this run.
            batchedCourseResults = false
            for (const { course, data } of batch) await accountForSave(course, await saveSingle(course, data))
            return
          }
          for (const { course } of batch) await accountForSave(course, { error: error as Error })
          return
        }
        for (const [index, { course }] of batch.entries()) {
          const outcome = reply?.results?.[index]
          const expectedId = `${course.code}_${course.semId || 'default'}`
          // A missing or malformed acknowledgment cannot authorize pruning.
          if (outcome?.ok === true && outcome.code === course.code && outcome.id === expectedId) {
            await accountForSave(course, { id: outcome.id })
          } else {
            await accountForSave(course, { error: new Error(outcome?.error || 'Invalid batch result acknowledgment') })
          }
        }
      }
      // Called by the reader with each course it has read.
      const onCourse = async (course: PortalCourse, data: AcademicData) => {
        if (batchedCourseResults === true) {
          try {
            queued.push({ course, data, payload: results.courseAcademicsPayload(course as Course, data) })
          } catch (error) {
            await accountForSave(course, { error: error as Error })
            return
          }
          if (queued.length === 6) await flushBatch()
        } else {
          // One result post overlaps the next sequential portal read.
          await finishSave()
          pendingSave = { course, promise: saveSingle(course, data) }
        }
      }
      try {
        await readAcademics(timedSession, {
          log,
          onStage,
          onCourses: (listed) => { courses = listed },
          onCourse,
          onCourseError: (course) => { failures.push(course.code) },
        })
      } finally {
        // Drain even when the next read fails; completion must never race a write.
        await finishSave()
        await flushBatch()
      }
      // An empty registration is not proof that stored offerings were removed.
      if (courses.length === 0) {
        return { scraped: 0, total: 0, failures: [] as string[], pruned: 0 }
      }
      if (scraped % 5 !== 0) await onProgress(scraped, courses.length)

      if (scraped === 0) throw new Error(`Could not update any of the ${courses.length} courses.`)

      let pruned = 0
      if (failures.length === 0) {
        pruned = await results.pruneStaleCourses(usn, seenCourseIds).catch((err: unknown) => {
          log('WARN', `Prune of stale courses failed (non-fatal): ${(err as Error).message}`)
          return 0
        })
      }

      return { scraped, total: courses.length, failures, pruned }
    },
  )

  const timingsMs: Record<string, number> = Object.fromEntries(Object.entries(timings).map(([key, value]) => [key, Math.round(value)]))
  timingsMs.total = Math.round(performance.now() - started)
  log('INFO', 'Academic stage timings (ms)', timingsMs)
  return { rateLimited, usn, ...result, timings_ms: timingsMs }
}
