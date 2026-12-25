/**
 * academic_history lane: one student's exam record. Nothing here is shared
 * between students, so the only freshness check is whether this student's
 * record was fetched recently.
 */
import msrit from 'msrit-scraper'
import type { StageOptions } from './shared.js'

const { readAcademicHistory } = msrit.readers

/** How long a stored record is taken as current. */
export const MAX_AGE_DAYS = 7

export interface AcademicHistoryMeta {
  has_history?: boolean
  last_scraped_at?: string | null
}

export type AcademicHistoryDecision =
  | { action: 'reuse'; lastScrapedAt: string | null | undefined }
  | { action: 'scrape'; reason: 'refresh_requested' | 'nothing_stored' | 'unknown_age' | 'stale' }

/**
 * - `reuse`  — a recent record exists.
 * - `scrape` — nothing stored, it has aged out, or a refresh was requested.
 */
export function decideAcademicHistoryWork(meta: AcademicHistoryMeta | null | undefined, forceRefresh = false, now = new Date()): AcademicHistoryDecision {
  if (forceRefresh) return { action: 'scrape', reason: 'refresh_requested' }
  if (!meta || !meta.has_history) return { action: 'scrape', reason: 'nothing_stored' }

  const at = meta.last_scraped_at ? new Date(meta.last_scraped_at) : null
  // An unreadable timestamp counts as stale: a refetch costs one login, a wrong reuse shows old results.
  if (!at || Number.isNaN(at.getTime())) return { action: 'scrape', reason: 'unknown_age' }

  const ageDays = (now.getTime() - at.getTime()) / 86_400_000
  if (ageDays >= MAX_AGE_DAYS) return { action: 'scrape', reason: 'stale' }
  return { action: 'reuse', lastScrapedAt: meta.last_scraped_at }
}

export async function runAcademicHistory({
  api,
  withPortalSession,
  usn,
  dob,
  secondFactor,
  forceRefresh = false,
  log = () => {},
  onStage = () => {},
  securityCodeRelay,
  waitHeartbeat,
}: StageOptions) {
  await onStage('checking')
  const meta: AcademicHistoryMeta | null = await api.getAcademicHistoryMeta(usn).catch((err: unknown) => {
    log('WARN', `Could not read the stored record's age (${(err as Error).message}); fetching it fresh.`)
    return null
  })
  const decision = decideAcademicHistoryWork(meta, forceRefresh)

  if (decision.action === 'reuse') {
    log('INFO', `Academic history was last refreshed ${decision.lastScrapedAt}; reusing it.`)
    return { rateLimited: false, usn, reused: true, sessions: 0 }
  }

  const { result, rateLimited } = await withPortalSession(
    { usn, dob, secondFactor, log, securityCodeRelay, waitHeartbeat },
    async (session) => {
      await onStage('login')
      await session.login()

      await onStage('academic_history')
      const history = await readAcademicHistory(session, { log })

      if (history.semesters.length === 0) {
        // No sessions means a page we did not understand; do not send it.
        const err = new Error('The Exam History page showed no exam sessions.')
        throw Object.assign(err, { retryable: false })
      }

      await onStage('saving')
      const { sessions_written: sessions, backlogs_written: backlogs } = await api.postAcademicHistory({
        usn,
        cumulative: history.cumulative,
        backlogs: history.backlogs,
        backlog_credits: history.backlog_credits,
        semesters: history.semesters,
        portal_updated_on: history.portal_updated_on,
      })
      log('INFO', `Stored ${sessions} exam session(s) and ${backlogs} back-log course(s)`)
      return { reused: false, sessions: sessions as number, backlogs: backlogs as number }
    },
  )

  return { rateLimited, usn, ...result }
}
