import { describe, expect, test, vi } from 'vitest'
import { decideTimetableWork, runTimetable } from '../src/managed/stages/timetable.js'
import { DOB, fakeApi, fakePortal } from './helpers.js'

const JOB = {
  usn: '1MS00XX000',
  dob: DOB,
  secondFactor: { type: 'father_mobile', value: '1234' },
}

describe('decideTimetableWork', () => {
  test('a section that already has this week is reused, not re-scraped', () => {
    const meta = { class_id: '24CY/A', has_current_week: true, last_scraped_at: '2026-09-08T06:00:00.000Z' }
    expect(decideTimetableWork(meta)).toEqual({ action: 'reuse', classId: '24CY/A' })
  })

  test('an explicit refresh goes around the reuse check', () => {
    const meta = { class_id: '24CY/A', has_current_week: true, last_scraped_at: '2026-09-08T06:00:00.000Z' }
    expect(decideTimetableWork(meta, true)).toEqual({ action: 'scrape', classId: '24CY/A' })
  })

  test('a section with nothing stored is scraped', () => {
    const meta = { class_id: '24CY/A', has_current_week: false, last_scraped_at: null }
    expect(decideTimetableWork(meta)).toEqual({ action: 'scrape', classId: '24CY/A' })
  })

  test('a student who forms no class has nowhere to put a timetable', () => {
    expect(decideTimetableWork({ class_id: null, has_current_week: false })).toEqual({ action: 'no_class' })
    expect(decideTimetableWork(null)).toEqual({ action: 'no_class' })
  })
})

describe('runTimetable', () => {
  const unusedPortal = fakePortal({}, () => { throw new Error('no portal session expected') })

  test('the reuse path returns without posting anything', async () => {
    const postTimetable = vi.fn()
    const api = fakeApi({
      getTimetableMeta: async () => ({ class_id: '24CY/A', has_current_week: true, last_scraped_at: null }),
      postTimetable,
    })
    const outcome = await runTimetable({ ...JOB, api, withPortalSession: unusedPortal })
    expect(outcome).toMatchObject({ reused: true, weeks: 0, classId: '24CY/A' })
    expect(postTimetable).not.toHaveBeenCalled()
  })

  test('no class fails the job without scheduling a retry', async () => {
    const api = fakeApi({ getTimetableMeta: async () => ({ class_id: null, has_current_week: false }) })
    await expect(runTimetable({ ...JOB, api, withPortalSession: unusedPortal })).rejects.toMatchObject({ retryable: false })
  })

  test.each([
    { name: 'first fill keeps the full walk', metaWindow: undefined, metaStop: undefined, forceRefresh: false, expectedWindow: undefined, expectedStop: undefined },
    { name: 'weekly refresh obeys the server window and empty-stop', metaWindow: 2, metaStop: 4, forceRefresh: false, expectedWindow: 2, expectedStop: 4 },
    { name: 'force refresh keeps the full walk but retains empty-stop', metaWindow: 2, metaStop: 4, forceRefresh: true, expectedWindow: undefined, expectedStop: 4 },
  ])('$name', async ({ metaWindow, metaStop, forceRefresh, expectedWindow, expectedStop }) => {
    let walkOptions: { windowWeeks?: number; stopAfterEmptyWeeks?: number } | undefined
    const posts: unknown[] = []
    const api = fakeApi({
      getTimetableMeta: async () => ({ class_id: '24CY/A', has_current_week: forceRefresh, walk_window_weeks: metaWindow, walk_stop_after_empty_weeks: metaStop }),
      postTimetable: async (payload: { weeks: unknown[] }) => { posts.push(payload); return { weeks_written: payload.weeks.length } },
    })
    const withPortalSession = fakePortal({
      login: async () => {},
      getTimetableWeeks: async (options: typeof walkOptions) => {
        walkOptions = options
        return [{ week_start: '2026-10-12', slots: [] }]
      },
    })
    const progress: unknown[][] = []
    const result = await runTimetable({ ...JOB, api, withPortalSession, forceRefresh, onProgress: (...args) => { progress.push(args) } })
    expect(walkOptions?.windowWeeks).toBe(expectedWindow)
    expect(walkOptions?.stopAfterEmptyWeeks).toBe(expectedStop)
    expect(result).toMatchObject({ weeks: 1 })
    expect(posts).toEqual([{ usn: JOB.usn, weeks: [{ week_start: '2026-10-12', slots: [] }] }])
    // Per-week progress would be one job PATCH per page load; the walk reports none.
    expect(progress).toEqual([])
  })
})
