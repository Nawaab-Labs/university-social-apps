import { describe, expect, test, vi } from 'vitest'
import { decideCoeWork, runCoeCalendar } from '../src/managed/stages/coeCalendar.js'
import { DOB, fakeApi, fakePortal } from './helpers.js'

const JOB = {
  usn: '1MS00XX000',
  dob: DOB,
  secondFactor: { type: 'father_mobile', value: '1234' },
}

describe('decideCoeWork', () => {
  test('a student already on a scraped CoE reuses it', () => {
    const meta = { coe_id: 'b-e_5_2026-2027', has_coe: true, last_scraped_at: '2026-09-11T06:00:00.000Z' }
    expect(decideCoeWork(meta)).toEqual({ action: 'reuse', coeId: 'b-e_5_2026-2027' })
  })

  test('an explicit refresh goes around the reuse check', () => {
    const meta = { coe_id: 'b-e_5_2026-2027', has_coe: true, last_scraped_at: null }
    expect(decideCoeWork(meta, true)).toEqual({ action: 'scrape', coeId: 'b-e_5_2026-2027' })
  })

  test('a student with no CoE on file is scraped', () => {
    expect(decideCoeWork({ coe_id: null, has_coe: false })).toEqual({ action: 'scrape', coeId: null })
    expect(decideCoeWork(null)).toEqual({ action: 'scrape', coeId: null })
  })

  test('an association with no scraped calendar behind it still scrapes', () => {
    expect(decideCoeWork({ coe_id: 'b-e_5_2026-2027', has_coe: false })).toEqual({ action: 'scrape', coeId: 'b-e_5_2026-2027' })
  })

  test.each([null, '', 'invalid', '2099', '2099-01-01', '2000-01-01T00:00:00.000Z', new Date().toISOString()])(
    'invalid or elapsed absence deadline %s still scrapes',
    (until) => {
      expect(decideCoeWork({ has_coe: false, no_coe_until: until })).toEqual({ action: 'scrape', coeId: null })
    },
  )

  test('a future absence deadline skips, and force refresh bypasses it', () => {
    const until = new Date(Date.now() + 86400000).toISOString()
    const meta = { has_coe: false, no_coe_until: until, cohort_reuse: true }
    expect(decideCoeWork(meta)).toEqual({ action: 'skip', until })
    expect(decideCoeWork(meta, true)).toEqual({ action: 'scrape', coeId: null })
  })
})

describe('runCoeCalendar', () => {
  let portalCalls = 0
  const portalWith = (scrapedCoe: unknown) => fakePortal({ login: async () => {}, getCoeCalendar: async () => scrapedCoe }, () => { portalCalls++ })

  test('the reuse path returns without posting anything', async () => {
    const postCoe = vi.fn()
    const api = fakeApi({
      getCoeMeta: async () => ({ coe_id: 'b-e_5_2026-2027', has_coe: true, last_scraped_at: null }),
      postCoe,
    })
    const outcome = await runCoeCalendar({ ...JOB, api, withPortalSession: portalWith(null) })
    expect(outcome).toMatchObject({ reused: true, events: 0, coeId: 'b-e_5_2026-2027' })
    expect(postCoe).not.toHaveBeenCalled()
  })

  test('skip is a successful lane result without opening a session or writing', async () => {
    const until = new Date(Date.now() + 86400000).toISOString()
    const postCoe = vi.fn()
    const postCoeNone = vi.fn()
    const api = fakeApi({
      getCoeMeta: async () => ({ has_coe: false, no_coe_until: until, cohort_reuse: true }),
      postCoe,
      postCoeNone,
    })
    const before = portalCalls
    expect(await runCoeCalendar({ ...JOB, api, withPortalSession: portalWith(null) })).toEqual({
      rateLimited: false, usn: JOB.usn, coeId: null, reused: false, skipped: true, events: 0,
    })
    expect(portalCalls).toBe(before)
    expect(postCoe).not.toHaveBeenCalled()
    expect(postCoeNone).not.toHaveBeenCalled()
  })

  for (const cohortReuse of [undefined, false, true]) {
    for (const failPost of [false, true]) {
      test(`empty portal records none only for server capability ${cohortReuse}, post failure ${failPost}`, async () => {
        const postCoeNone = vi.fn(async (usn: string) => {
          expect(usn).toBe(JOB.usn)
          if (failPost) throw new Error('unavailable')
        })
        const api = fakeApi({ getCoeMeta: async () => ({ has_coe: false, cohort_reuse: cohortReuse }), postCoeNone })
        const logs: unknown[][] = []
        const run = runCoeCalendar({ ...JOB, api, withPortalSession: portalWith(null), log: (...args) => { logs.push(args) } })
        await expect(run).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/no Calendar of Events/) })
        expect(postCoeNone).toHaveBeenCalledTimes(cohortReuse === true ? 1 : 0)
        expect(logs.some(([level]) => level === 'WARN')).toBe(cohortReuse === true && failPost)
      })
    }
  }

  test('a forced refresh that finds no CoE does not record none for the cohort', async () => {
    const postCoeNone = vi.fn()
    const api = fakeApi({ getCoeMeta: async () => ({ has_coe: false, cohort_reuse: true }), postCoeNone })
    await expect(runCoeCalendar({ ...JOB, api, withPortalSession: portalWith(null), forceRefresh: true }))
      .rejects.toThrow(/no Calendar of Events/)
    expect(postCoeNone).not.toHaveBeenCalled()
  })

  for (const forceRefresh of [false, true]) {
    test(`server reuse still scrapes when forced=${forceRefresh}`, async () => {
      const until = new Date(Date.now() + 86400000).toISOString()
      const postCoe = vi.fn(async () => ({ coe_id: '3', cohorts: 1, covers_scraping_student: false, events_received: 0 }))
      const postCoeNone = vi.fn()
      const api = fakeApi({
        getCoeMeta: async () => ({ has_coe: true, coe_id: '3', cohort_reuse: true, no_coe_until: until }),
        postCoe,
        postCoeNone,
      })
      const withPortalSession = portalWith({ coe: { title: 'Current CoE' }, events: [], markedDays: [] })
      const before = portalCalls
      const outcome = await runCoeCalendar({ ...JOB, api, withPortalSession, forceRefresh })
      expect(portalCalls - before).toBe(forceRefresh ? 1 : 0)
      expect(postCoe).toHaveBeenCalledTimes(forceRefresh ? 1 : 0)
      expect('skipped' in outcome && outcome.skipped === true).toBe(!forceRefresh)
      expect(postCoeNone).not.toHaveBeenCalled()
    })
  }
})
