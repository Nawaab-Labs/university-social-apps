import { beforeEach, describe, expect, test } from 'vitest'
import { runBootstrap } from '../src/managed/stages/bootstrap.js'
import { runPrivateDetails } from '../src/managed/stages/privateDetails.js'
import { DOB, SECOND_FACTOR, fakeApi, fakePortal } from './helpers.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Payload = Record<string, any>

let writes: Payload[]
let batches: Payload[]
let photoError: boolean
let photoBytes: Buffer | null
let courses: Payload[]
let batchError: Error | null
let alterReply: ((reply: Payload) => Payload) | null

const api = fakeApi({
  postResults: async (payload: Payload) => { writes.push(payload); return {} },
  postResultsBatch: async (payload: Payload) => {
    batches.push(payload)
    writes.push({ batchStored: true })
    if (batchError) throw batchError
    const reply = { results: (payload.courses as Payload[]).map(({ courses: [course] }) => ({
      code: course.code, ok: true, id: `${course.code}_${course.sem_id || 'default'}`,
    })) }
    return alterReply ? alterReply(reply) : reply
  },
  postMugshot: async () => {
    if (photoError) throw new Error('Synthetic storage failure')
    writes.push({ photoStored: true })
    return { outcome: 'stored' }
  },
})
const withPortalSession = fakePortal({
  login: async () => {},
  getDashboard: async () => ({ courses, studentName: null, program: 'B.E-CY', semester: 1, section: 'A' }),
  getMugshotBuffer: async () => photoBytes,
  getFeeProfile: async () => ({ email: 'fixture@example.invalid', courseFull: 'Synthetic course' }),
})
const options = { api, withPortalSession, usn: '1MS00CY900-T', dob: DOB, secondFactor: SECOND_FACTOR }

beforeEach(() => {
  writes = []; photoError = false; photoBytes = Buffer.from('synthetic photo'); courses = []; batches = []; batchError = null; alterReply = null
})

describe('runBootstrap', () => {
  test('bootstrap completion marker follows profile and photo writes even when the dashboard name is missing', async () => {
    const result = await runBootstrap(options)
    expect(result.courseCount).toBe(0)
    expect(writes.at(-1)).toEqual({ usn: options.usn, bootstrap_complete: true })
    expect(writes.findIndex(p => p.photoStored)).toBeLessThan(writes.findIndex(p => p.bootstrap_complete))
  })

  test('failed photo storage never declares bootstrap complete', async () => {
    photoError = true
    await expect(runBootstrap(options)).rejects.toMatchObject({ mugshotInfraFailure: true })
    expect(writes.every(p => !p.bootstrap_complete)).toBe(true)
  })

  test('missing photo never declares bootstrap complete', async () => {
    photoBytes = null
    await expect(runBootstrap(options)).rejects.toMatchObject({ mugshotMissing: true })
    expect(writes.every(p => !p.bootstrap_complete)).toBe(true)
  })

  test('rejected portal-email verification performs no profile writes or completion marker', async () => {
    await expect(runBootstrap({ ...options, emailVerificationRequired: true, verifyEmail: async () => false })).rejects.toThrow(/Verification failed/)
    expect(writes).toEqual([])
  })

  function dashboardCourses(count: number) {
    return Array.from({ length: count }, (_, i) => ({ code: `C${i}`, name: `Course ${i}`, courseId: i, secId: 2, semId: 1 }))
  }

  test('bootstrap batches only course metadata in groups of six after student and email verification', async () => {
    courses = dashboardCourses(13)
    let verified = false
    const result = await runBootstrap({ ...options, batchedCourseResults: true, jobId: 'fixture-job',
      emailVerificationRequired: true, verifyEmail: async () => {
        expect(writes.length).toBe(0)
        verified = true
        return true
      } })
    expect(verified).toBe(true)
    expect(result.courseCount).toBe(13)
    expect(batches.map(p => p.courses.length)).toEqual([6, 6, 1])
    expect(batches.every(p => p.usn === options.usn && p.job_id === 'fixture-job')).toBe(true)
    expect(batches[0]?.courses[0]).toEqual({ courses: [{ code: 'C0', name: 'Course 0', course_id: 0, sec_id: 2, sem_id: 1 }] })
    expect(writes[0]?.student).toBeTruthy()
    expect(writes[0]?.department_code.code).toBe('CY')
    expect(writes[4]?.student.email).toBe('fixture@example.invalid')
    expect(writes[5]).toEqual({ photoStored: true })
    expect(writes[6]).toEqual({ usn: options.usn, bootstrap_complete: true })
  })

  for (const hint of [undefined, false, 'true']) {
    test(`bootstrap keeps single course posts without a literal true hint (${hint})`, async () => {
      courses = dashboardCourses(2)
      await runBootstrap({ ...options, batchedCourseResults: hint })
      expect(batches.length).toBe(0)
      expect(writes.slice(1, 3).map(p => p.courses[0].code)).toEqual(['C0', 'C1'])
    })
  }

  for (const status of [404, 405, 503]) {
    test(`bootstrap HTTP ${status} replays the chunk and uses singles for the rest of the run`, async () => {
      courses = dashboardCourses(13)
      batchError = Object.assign(new Error('Unavailable'), { status })
      await runBootstrap({ ...options, batchedCourseResults: true })
      expect(batches.length).toBe(1)
      const singles = writes.filter(p => p.courses)
      expect(singles.map(p => p.courses[0].code)).toEqual(courses.map(c => c.code))
      expect(singles.slice(0, 6).map(({ usn: _usn, ...p }) => p)).toEqual(batches[0]?.courses)
      expect(writes.at(-1)?.bootstrap_complete).toBe(true)
    })
  }

  for (const error of [Object.assign(new Error('Server failure'), { status: 500 }),
    Object.assign(new Error('Timeout'), { timedOut: true })]) {
    test(`bootstrap ${error.message} fails without replay or completion`, async () => {
      courses = dashboardCourses(7)
      batchError = error
      await expect(runBootstrap({ ...options, batchedCourseResults: true })).rejects.toBe(error)
      expect(batches.length).toBe(1)
      expect(writes.every(p => !p.courses && !p.bootstrap_complete && !p.photoStored)).toBe(true)
    })
  }

  for (const kind of ['missing', 'failed', 'wrong code', 'wrong id']) {
    test(`bootstrap ${kind} acknowledgment prevents photo and completion`, async () => {
      courses = dashboardCourses(2)
      alterReply = reply => {
        if (kind === 'missing') return {}
        if (kind === 'failed') reply.results[1] = { code: 'C1', ok: false }
        if (kind === 'wrong code') reply.results[1].code = 'OTHER'
        if (kind === 'wrong id') reply.results[1].id = 'C1_other-semester'
        return reply
      }
      await expect(runBootstrap({ ...options, batchedCourseResults: true })).rejects.toThrow(/acknowledgment/)
      expect(writes.every(p => !p.bootstrap_complete && !p.photoStored)).toBe(true)
    })
  }

  test('enabled batching with no registration preserves profile, photo and completion without a batch', async () => {
    await runBootstrap({ ...options, batchedCourseResults: true })
    expect(batches.length).toBe(0)
    expect(writes.at(-1)?.bootstrap_complete).toBe(true)
  })

  test('enabled batching never writes data when email verification is rejected', async () => {
    courses = dashboardCourses(2)
    await expect(runBootstrap({ ...options, batchedCourseResults: true,
      emailVerificationRequired: true, verifyEmail: async () => false })).rejects.toThrow(/Verification failed/)
    expect(writes).toEqual([])
    expect(batches).toEqual([])
  })

  test('private-details already combines every FEE field in one single-route post', async () => {
    await runPrivateDetails({ ...options, batchedCourseResults: true })
    expect(batches).toEqual([])
    expect(writes).toEqual([{ usn: options.usn, student: {
      email: 'fixture@example.invalid', mobile: null, quota: null,
      category_claimed: null, category_alloted: null,
      course_full: 'Synthetic course', batch: null,
    } }])
  })
})
