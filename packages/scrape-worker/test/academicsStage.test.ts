import { beforeEach, describe, expect, test } from 'vitest'
import type { Course } from '../src/managed/types.js'
import { createResults } from '../src/managed/results.js'
import { runAcademics } from '../src/managed/stages/academics.js'
import { DOB, SECOND_FACTOR, fakeApi, fakePortal } from './helpers.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Payload = Record<string, any>
interface Deferred { promise: Promise<void>; resolve: () => void }

let writes: Payload[]
let visited: string[]
let failCode: string | null
let limited: boolean | string
let failSaveCode: string | null
let saveGate: Deferred | null
let onRead: ((code: string) => void) | null
let listedCourses: Course[]
let unrecognized: string | null
let prepared: boolean
let batches: Payload[]
let batchFailure: boolean | Error
let badBatchReply: boolean

const courses = ['A', 'B'].map((code, i) => ({
  code, name: code, courseId: i + 1, secId: 1, semId: 4, attendance: 75, attLink: code, cieLink: code,
})) as unknown as Course[]
const course0 = courses[0] as Course

const api = fakeApi({
  postResults: async (payload: Payload) => {
    writes.push(payload)
    const code = payload.courses?.[0]?.code
    if (code === 'A' && saveGate) await saveGate.promise
    if (code && code === failSaveCode) throw new Error('Fixture result write failure')
    return { pruned: 0 }
  },
  postResultsBatch: async (payload: Payload) => {
    batches.push(payload)
    if (batchFailure instanceof Error) throw batchFailure
    if (batchFailure) throw new Error('Fixture network failure')
    if (badBatchReply) return {}
    return { results: (payload.courses as Payload[]).map(p => {
      const course = p.courses[0]
      return course.code === failSaveCode ? { code: course.code, ok: false, error: 'Fixture validation failure' }
        : { code: course.code, ok: true, id: `${course.code}_${course.sem_id}` }
    }) }
  },
})

function rateLimit(): never {
  throw Object.assign(new Error('Limited'), { rateLimited: true })
}

const withPortalSession = fakePortal({
  prepareAcademicReader: () => { prepared = true },
  login: async () => { expect(prepared).toBe(true); visited.push('login') },
  getDashboard: async () => ({ courses: listedCourses }),
  readAcademicSection: async (kind: string, code: string) => {
    visited.push(`${kind}:${code}`)
    if (kind === 'attendance') onRead?.(code)
    if (limited === true || limited === code) rateLimit()
    if (code === failCode) throw new Error('Fixture failure')
    return { recognized: kind !== unrecognized, data: kind === 'attendance'
      ? { records: [{ date: '01-07-2026', timeSlot: '09:00', status: 'Present' }], totalPresent: 3, totalAbsent: 1, stillToGo: 6 }
      : [{ IA1: '18/20' }] }
  },
  getAttendanceDetail: async (code: string) => {
    visited.push(`attendance:${code}`)
    onRead?.(code)
    if (limited === true || limited === code) rateLimit()
    if (code === failCode) throw new Error('Fixture failure')
    return { records: [{ date: '01-07-2026', timeSlot: '09:00', status: 'Present' }], totalPresent: 3, totalAbsent: 1, stillToGo: 6 }
  },
  getCIEDetail: async (code: string) => { visited.push(`cie:${code}`); return [{ IA1: '18/20' }] },
  recoverToDashboard: async () => { visited.push('recover') },
  getFeeProfile: async () => { throw new Error('Academics must never request fees') },
  getMugshotBuffer: async () => { throw new Error('Academics must never request photos') },
})
const base = { api, withPortalSession, usn: 'TEST', dob: DOB, secondFactor: SECOND_FACTOR }

beforeEach(() => {
  writes = []; visited = []; failCode = null; limited = false; failSaveCode = null; saveGate = null; onRead = null
  listedCourses = courses; unrecognized = null; prepared = false
  batches = []; batchFailure = false; badBatchReply = false
})

function deferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>(r => { resolve = r })
  return { promise, resolve }
}

describe('runAcademics', () => {
  test('returning-user refresh uses one login, only academics, and one complete results post per course', async () => {
    const result = await runAcademics(base)
    expect(result.scraped).toBe(2)
    expect(visited).toEqual(['login', 'attendance:A', 'cie:A', 'attendance:B', 'cie:B'])
    expect(writes.length).toBe(3) // two complete offerings + prune
    expect(writes[0]?.courses).toEqual([{ code: 'A', name: 'A', course_id: 1, sec_id: 1, sem_id: 4 }])
    expect(writes[0]?.summaries[0].total_present).toBe(3)
    expect(writes[0]?.records[0].date).toBe('2026-07-01')
    expect(writes[0]?.cie_marks[0].marks_obtained).toBe('18')
    expect(writes[0]?.complete_academics_for).toEqual([{ course_code: 'A', sem_id: 4, attendance: true, cie: true }])
    expect(writes.every(payload => !payload.student && !payload.department_code)).toBe(true)
    expect(writes[2]?.prune_to_course_keys).toEqual(['A_4', 'B_4'])
  })

  test('partial failures never prune existing courses or publish a partial failed offering', async () => {
    failCode = 'A'
    const result = await runAcademics(base)
    expect(result.failures).toEqual(['A'])
    expect(writes.length).toBe(1)
    expect(writes[0]?.courses[0].code).toBe('B')
    expect(visited).toContain('recover')
  })

  test('a complete empty offering explicitly replaces previous attendance and CIE data', async () => {
    await createResults(api).saveCourseAcademics('TEST', course0, {
      summary: { percentage: 0, totalPresent: 0, totalAbsent: 0, stillToGo: 20 },
      records: [], cieMarks: [],
      attendanceRead: true, cieRead: true,
    })
    expect(writes.length).toBe(1)
    expect(writes[0]?.complete_academics_for).toEqual([{ course_code: 'A', sem_id: 4, attendance: true, cie: true }])
    expect(writes[0]?.records).toEqual([])
    expect(writes[0]?.cie_marks).toEqual([])
  })

  test('missing attendance link never completes or overwrites attendance', async () => {
    listedCourses = [{ ...course0, attLink: null } as unknown as Course]
    await runAcademics(base)
    expect(visited).toEqual(['login', 'cie:A'])
    expect(writes[0]?.complete_academics_for).toEqual([{ course_code: 'A', sem_id: 4, cie: true }])
    expect(writes[0]?.records).toBeUndefined()
    expect(writes[0]?.summaries).toBeUndefined()
  })

  test('missing CIE link never completes or overwrites CIE', async () => {
    listedCourses = [{ ...course0, cieLink: null } as unknown as Course]
    await runAcademics(base)
    expect(visited).toEqual(['login', 'attendance:A'])
    expect(writes[0]?.complete_academics_for).toEqual([{ course_code: 'A', sem_id: 4, attendance: true }])
    expect(writes[0]?.cie_marks).toBeUndefined()
  })

  test('unverified section cannot publish empty replacement or prune existing courses', async () => {
    unrecognized = 'attendance'
    await expect(runAcademics(base)).rejects.toThrow()
    expect(writes).toEqual([])
  })

  test('no registered courses preserves existing data without a retryable failure', async () => {
    listedCourses = []
    const result = await runAcademics(base)
    expect(result.total).toBe(0)
    expect(result.scraped).toBe(0)
    expect(writes).toEqual([])
  })

  test('rate limits stop remaining portal requests and never prune', async () => {
    limited = true
    await expect(runAcademics(base)).rejects.toMatchObject({ rateLimited: true })
    expect(visited).toEqual(['login', 'attendance:A'])
    expect(writes.length).toBe(0)
  })

  test('reads overlap a save but writes and completion wait for acknowledgment', { timeout: 2000 }, async () => {
    saveGate = deferred()
    const nextRead = deferred()
    onRead = code => { if (code === 'B') nextRead.resolve() }
    let completed = false
    const progress: number[] = []
    const run = runAcademics({ ...base, onProgress: n => { progress.push(n) } }).then(result => { completed = true; return result })
    try {
      await nextRead.promise
      await new Promise(resolve => setImmediate(resolve))
      expect(writes.length).toBe(1) // second result post cannot overtake first
      expect(completed).toBe(false)
      expect(progress).toEqual([])
    } finally { saveGate.resolve() }
    expect((await run).scraped).toBe(2)
    expect(writes[2]?.prune_to_course_keys).toEqual(['A_4', 'B_4'])
    expect(progress).toEqual([2])
  })

  test('a failed background save is a failed course and prevents pruning', async () => {
    failSaveCode = 'A'
    const result = await runAcademics(base)
    expect(result.scraped).toBe(1)
    expect(result.failures).toEqual(['A'])
    expect(writes.every(p => !p.prune_to_course_keys)).toBe(true)
    expect(visited).not.toContain('recover') // database error did not lose portal login
  })

  test('a later rate limit drains the outstanding result before reporting failure', { timeout: 2000 }, async () => {
    saveGate = deferred()
    const nextRead = deferred()
    limited = 'B'
    onRead = code => { if (code === 'B') nextRead.resolve() }
    let settled = false
    const run = runAcademics(base).then(() => expect.fail('Rate limit must fail'), (err: { rateLimited?: boolean }) => { settled = true; expect(err.rateLimited).toBe(true) })
    try {
      await nextRead.promise
      await new Promise(resolve => setImmediate(resolve))
      expect(settled).toBe(false)
      expect(writes.length).toBe(1)
    } finally { saveGate.resolve() }
    await run
    expect(writes.length).toBe(1)
    expect(visited).toEqual(['login', 'attendance:A', 'cie:A', 'attendance:B'])
  })

  test('batching posts ceil(courses / 6) requests, preserves payloads and accounts before pruning', async () => {
    listedCourses = Array.from({ length: 25 }, (_, i) => ({ ...course0, code: `C${i}` }))
    const progress: number[] = []
    const result = await runAcademics({ ...base, jobId: 'fixture-job', batchedCourseResults: true, onProgress: n => { progress.push(n) } })
    expect(result.scraped).toBe(25)
    expect(batches.map(b => b.courses.length)).toEqual([6, 6, 6, 6, 1])
    expect(batches[0]?.job_id).toBe('fixture-job')
    expect(batches[0]?.usn).toBe('TEST')
    expect(batches[0]?.courses[0].records[0].date).toBe('2026-07-01')
    expect(progress).toEqual([5, 10, 15, 20, 25])
    expect(writes.length).toBe(1)
    expect(writes[0]?.prune_to_course_keys).toEqual(listedCourses.map(c => `${c.code}_4`))
  })

  test('batch partial failures account for each course and prevent pruning', async () => {
    failSaveCode = 'A'
    const result = await runAcademics({ ...base, batchedCourseResults: true })
    expect(result.scraped).toBe(1)
    expect(result.failures).toEqual(['A'])
    expect(writes.length).toBe(0)
  })

  test('failed batch requests mark every included course failed, then continue', async () => {
    listedCourses = Array.from({ length: 7 }, (_, i) => ({ ...course0, code: `C${i}` }))
    onRead = () => { if (batches.length) batchFailure = false }
    batchFailure = true
    const result = await runAcademics({ ...base, batchedCourseResults: true })
    expect(result.scraped).toBe(1)
    expect(result.failures).toEqual(listedCourses.slice(0, 6).map(c => c.code))
    expect(writes.length).toBe(0)
  })

  test('malformed batch acknowledgments never authorize pruning', async () => {
    badBatchReply = true
    await expect(runAcademics({ ...base, batchedCourseResults: true })).rejects.toThrow(/Could not update any/)
    expect(writes.length).toBe(0)
  })

  test('rate limit finally flushes queued results without pruning', async () => {
    limited = 'B'
    await expect(runAcademics({ ...base, batchedCourseResults: true })).rejects.toMatchObject({ rateLimited: true })
    expect(batches.length).toBe(1)
    expect(batches[0]?.courses.length).toBe(1)
    expect(batches[0]?.courses[0].courses[0].code).toBe('A')
    expect(writes.length).toBe(0)
  })

  test('batching preserves portal failures and never prunes a partial scrape', async () => {
    failCode = 'A'
    const result = await runAcademics({ ...base, batchedCourseResults: true })
    expect(result.failures).toEqual(['A'])
    expect(result.scraped).toBe(1)
    expect(batches[0]?.courses[0].courses[0].code).toBe('B')
    expect(writes.length).toBe(0)
  })

  for (const status of [404, 405, 503]) {
    test(`HTTP ${status} falls back for the queued courses and disables batching for the run`, async () => {
      listedCourses = Array.from({ length: 13 }, (_, i) => ({ ...course0, code: `C${i}` }))
      batchFailure = Object.assign(new Error('Fixture unavailable batch route'), { status })
      const progress: number[] = []
      const result = await runAcademics({ ...base, batchedCourseResults: true, onProgress: n => { progress.push(n) } })
      expect(batches.length).toBe(1)
      expect(batches[0]?.courses.length).toBe(6)
      expect(result.scraped).toBe(13)
      expect(result.failures).toEqual([])
      expect(writes.slice(0, 13).map(p => p.courses[0].code)).toEqual(listedCourses.map(c => c.code))
      expect(writes.slice(0, 6).map(({ usn: _usn, ...payload }) => payload)).toEqual(batches[0]?.courses)
      expect(writes[13]?.prune_to_course_keys).toEqual(listedCourses.map(c => `${c.code}_4`))
      expect(progress).toEqual([5, 10, 13])
    })
  }

  test('a failed per-course fallback is counted alone and prevents pruning', async () => {
    batchFailure = Object.assign(new Error('Fixture rollback'), { status: 503 })
    failSaveCode = 'A'
    const result = await runAcademics({ ...base, batchedCourseResults: true })
    expect(result.scraped).toBe(1)
    expect(result.failures).toEqual(['A'])
    expect(writes.length).toBe(2)
    expect(writes.every(p => !p.prune_to_course_keys)).toBe(true)
  })

  for (const error of [Object.assign(new Error('Fixture server error'), { status: 500 }),
    Object.assign(new Error('Fixture timeout'), { timedOut: true })]) {
    test(`${error.message} fails the batch without per-course fallback`, async () => {
      batchFailure = error
      await expect(runAcademics({ ...base, batchedCourseResults: true })).rejects.toThrow(/Could not update any/)
      expect(batches.length).toBe(1)
      expect(writes.length).toBe(0)
    })
  }
})
