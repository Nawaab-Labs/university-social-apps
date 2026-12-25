/**
 * coe_calendar lane: the portal's Calendar of Events. One CoE covers many
 * cohorts, so a student already on a scraped CoE exits before any portal
 * session opens; `forceRefresh` goes around that check.
 */
import msrit from 'msrit-scraper'
import type { StageOptions } from './shared.js'

const { readCoeCalendar } = msrit.readers

export interface CoeMeta {
  coe_id?: string | null
  has_coe?: boolean
  last_scraped_at?: string | null
  no_coe_until?: string | null
  cohort_reuse?: boolean
}

export type CoeDecision =
  | { action: 'skip'; until: string }
  | { action: 'reuse'; coeId: string | null | undefined }
  | { action: 'scrape'; coeId: string | null }

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

/**
 * - `skip`   — no CoE for this cohort until the server's retry deadline.
 * - `reuse`  — the student is already on a scraped CoE.
 * - `scrape` — nothing stored, or a refresh was requested.
 */
export function decideCoeWork(meta: CoeMeta | null | undefined, forceRefresh = false): CoeDecision {
  const until = meta?.no_coe_until
  if (!forceRefresh && typeof until === 'string' && ISO_TIMESTAMP.test(until) && Date.parse(until) > Date.now()) {
    return { action: 'skip', until }
  }
  if (meta && meta.has_coe && !forceRefresh) return { action: 'reuse', coeId: meta.coe_id }
  return { action: 'scrape', coeId: meta?.coe_id ?? null }
}

export async function runCoeCalendar({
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
  const meta: CoeMeta | null = await api.getCoeMeta(usn)
  const decision = decideCoeWork(meta, forceRefresh)

  if (decision.action === 'skip') {
    log('INFO', `No CoE for this cohort; skipping until ${decision.until}.`)
    return { rateLimited: false, usn, coeId: null, reused: false, skipped: true, events: 0 }
  }

  if (decision.action === 'reuse') {
    log('INFO', `Already associated with a scraped CoE (${decision.coeId}, last refreshed ${meta?.last_scraped_at || 'unknown'}); reusing it.`)
    return { rateLimited: false, usn, coeId: decision.coeId, reused: true, events: 0 }
  }

  const { result, rateLimited } = await withPortalSession(
    { usn, dob, secondFactor, log, securityCodeRelay, waitHeartbeat },
    async (session) => {
      await onStage('login')
      await session.login()

      await onStage('coe_calendar')
      const scraped = await readCoeCalendar(session, { log })

      if (!scraped?.coe?.title) {
        // A forced refresh that finds nothing is not evidence the cohort has none.
        if (meta?.cohort_reuse === true && !forceRefresh) {
          try { await api.postCoeNone(usn) }
          catch { log('WARN', 'Could not record that this cohort has no CoE.') }
        }
        const err = new Error('The portal showed no Calendar of Events for this student.')
        throw Object.assign(err, { retryable: false })
      }

      await onStage('saving')
      const saved = await api.postCoe({
        usn,
        coe: scraped.coe,
        events: scraped.events || [],
        marked_days: scraped.markedDays || [],
      })
      if (!saved.covers_scraping_student) {
        // Not fatal: the calendar is stored and other cohorts may resolve to it.
        log('WARN', `CoE ${saved.coe_id} lists no cohort matching the student who scraped it.`)
      }
      log('INFO', `Stored CoE ${saved.coe_id} covering ${saved.cohorts} cohort(s); ${saved.events_received} event(s) read, ${saved.entries_written} calendar entr(ies) written`)
      return { coeId: saved.coe_id as string, reused: false, events: saved.events_received as number }
    },
  )

  return { rateLimited, usn, ...result }
}
