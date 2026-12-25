import { describe, expect, test } from 'vitest'
import { decideAcademicHistoryWork, MAX_AGE_DAYS } from '../src/managed/stages/academicHistory.js'

const NOW = new Date('2026-09-14T06:00:00Z')
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()

describe('decideAcademicHistoryWork', () => {
  test('scrapes when nothing is stored', () => {
    expect(decideAcademicHistoryWork(null, false, NOW)).toEqual({ action: 'scrape', reason: 'nothing_stored' })
    expect(decideAcademicHistoryWork({ has_history: false }, false, NOW)).toEqual({ action: 'scrape', reason: 'nothing_stored' })
  })

  test('reuses a record younger than the window', () => {
    const meta = { has_history: true, last_scraped_at: daysAgo(MAX_AGE_DAYS - 1) }
    expect(decideAcademicHistoryWork(meta, false, NOW)).toEqual({ action: 'reuse', lastScrapedAt: meta.last_scraped_at })
  })

  test('re-scrapes once the record has aged out', () => {
    const meta = { has_history: true, last_scraped_at: daysAgo(MAX_AGE_DAYS) }
    expect(decideAcademicHistoryWork(meta, false, NOW)).toEqual({ action: 'scrape', reason: 'stale' })
  })

  test('treats an unreadable or missing timestamp as stale, not as current', () => {
    expect(decideAcademicHistoryWork({ has_history: true }, false, NOW)).toMatchObject({ reason: 'unknown_age' })
    expect(decideAcademicHistoryWork({ has_history: true, last_scraped_at: 'not a date' }, false, NOW)).toMatchObject({ reason: 'unknown_age' })
  })

  test('an explicit refresh goes around the window entirely', () => {
    const meta = { has_history: true, last_scraped_at: NOW.toISOString() }
    expect(decideAcademicHistoryWork(meta, true, NOW)).toEqual({ action: 'scrape', reason: 'refresh_requested' })
  })
})
