/**
 * timetable lane: one section's weekly grid. The page is shared by a whole
 * section, so a section that already has the current week exits before any
 * portal session opens; `forceRefresh` goes around that check.
 */
import msrit from 'msrit-scraper'
import type { StageOptions } from './shared.js'

const { readTimetable } = msrit.readers

export interface TimetableMeta {
  class_id?: string | null
  has_current_week?: boolean
  last_scraped_at?: string | null
  walk_window_weeks?: number
  walk_stop_after_empty_weeks?: number
}

export type TimetableDecision =
  | { action: 'no_class' }
  | { action: 'reuse'; classId: string }
  | { action: 'scrape'; classId: string }

/**
 * - `no_class` — nowhere to put a timetable; a retry cannot fix it.
 * - `reuse`    — a classmate already fetched this week.
 * - `scrape`   — nothing stored, or a refresh was requested.
 */
export function decideTimetableWork(meta: TimetableMeta | null | undefined, forceRefresh = false): TimetableDecision {
  if (!meta || !meta.class_id) return { action: 'no_class' }
  if (meta.has_current_week && !forceRefresh) return { action: 'reuse', classId: meta.class_id }
  return { action: 'scrape', classId: meta.class_id }
}

export async function runTimetable({
  api,
  withPortalSession,
  usn,
  dob,
  secondFactor,
  sharedSession,
  forceRefresh = false,
  log = () => {},
  onStage = () => {},
  onProgress = () => {},
  securityCodeRelay,
  waitHeartbeat,
}: StageOptions) {
  await onStage('checking')
  const meta: TimetableMeta | null = await api.getTimetableMeta(usn)
  const decision = decideTimetableWork(meta, forceRefresh)

  if (decision.action === 'no_class') {
    // A postgraduate programme, or a bootstrap that has not landed yet.
    const err = new Error('This student resolves to no class, so there is no section timetable to fetch.')
    throw Object.assign(err, { retryable: false })
  }

  if (decision.action === 'reuse') {
    log('INFO', `Section ${decision.classId} already has this week's timetable (last refreshed ${meta?.last_scraped_at || 'unknown'}); reusing it.`)
    return { rateLimited: false, usn, classId: decision.classId, reused: true, weeks: 0 }
  }

  const { result, rateLimited } = await withPortalSession(
    { usn, dob, secondFactor, sharedSession, log, securityCodeRelay, waitHeartbeat },
    async (session) => {
      await onStage('login')
      await session.login()

      await onStage('timetable')
      // The server may set a window and an empty-stop; force stays full-window
      // but keeps the empty-stop.
      const weeks = await readTimetable(session, {
        windowWeeks: forceRefresh ? undefined : meta?.walk_window_weeks,
        stopAfterEmptyWeeks: meta?.walk_stop_after_empty_weeks,
        onWeek: (scraped, total) => { void onProgress(scraped, total) },
        log,
      })

      if (weeks.length === 0) {
        const err = new Error('The portal showed no timetable for this section.')
        throw Object.assign(err, { retryable: false })
      }

      await onStage('saving')
      const { weeks_written: written } = await api.postTimetable({ usn, weeks })
      log('INFO', `Stored ${written} week(s) for section ${decision.classId}`)
      return { classId: decision.classId, reused: false, weeks: written as number }
    },
  )

  return { rateLimited, usn, ...result }
}
