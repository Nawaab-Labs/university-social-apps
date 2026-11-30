import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildPushBody } from '../src/main/desktop/push'
import { LIBRARY_VERSION } from '../src/main/scraper/version'
import { PUSHABLE_DATASETS } from '../src/shared/datasets'
import { buildParts, mapAcademicHistory, mapAcademics, summarizeParts } from '../src/shared/pushBody'
import { sampleAcademicHistory, sampleAcademics } from './fixtures'

/** The server's identity key list (`IDENTITY_KEYS` in its `academicsPush.ts`), copied here as the contract. */
const SERVER_IDENTITY_KEYS = [
  'name', 'student_name', 'full_name', 'usn', 'student_usn', 'roll_number',
  'email', 'email_address', 'mobile', 'phone', 'phone_number',
  'dob', 'date_of_birth', 'birth_date', 'dob_dd', 'dob_mm', 'dob_yyyy',
  'photo', 'mugshot', 'mugshot_url', 'mugshot_hash', 'avatar', 'image',
  'fee_profile', 'fees', 'quota', 'category', 'category_claimed', 'category_alloted',
  'second_factor_type', 'second_factor_value', 'father_mobile', 'mother_mobile', 'abc_id',
  'password', 'credentials', 'cookie', 'cookies',
  'student', 'profile', 'program', 'branch', 'section', 'batch', 'semester', 'course_full',
].map((key) => key.toLowerCase().replace(/[^a-z0-9]/g, ''))

function keysDeep(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysDeep(item, into))
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      into.add(key)
      keysDeep(item, into)
    }
  }
  return into
}

const NOW = new Date('2026-12-01T10:00:00Z')
const FETCHED = new Date('2026-12-01T09:00:00Z')

function input(overrides: Partial<Parameters<typeof buildPushBody>[0]> = {}): Parameters<typeof buildPushBody>[0] {
  return {
    selection: ['academics', 'academic_history'],
    data: { academics: { savedAt: FETCHED, value: sampleAcademics() }, academic_history: { savedAt: FETCHED, value: sampleAcademicHistory() } },
    appVersion: '0.1.0-test',
    platform: 'macos',
    libraryVersion: '0.1.0',
    now: NOW,
    ...overrides,
  }
}

describe('push body (DS-05)', () => {
  it('has the shape the server expects, and nothing else at the top', () => {
    const built = buildPushBody(input())
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(Object.keys(built.body).sort()).toEqual(['academic_history', 'academics', 'client', 'schema_version', 'scraped_at'])
    expect(built.body.schema_version).toBe(1)
    expect(built.body.client).toEqual({ app_version: '0.1.0-test', platform: 'macos', library_version: '0.1.0' })
    expect(built.body.scraped_at).toBe('2026-12-01T09:00:00.000Z')
    expect(built.body.scraped_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })

  it('maps courses field for field, as stored', () => {
    const body = mapAcademics(sampleAcademics())
    expect(body.courses[0]).toEqual({
      course_code: 'XX101',
      sem_id: 9001,
      attendance: {
        percentage: 80,
        total_present: 8,
        total_absent: 2,
        still_to_go: 10,
        records: [
          { date: '2026-01-05', time_slot: '09:00-10:00', status: 'Present' },
          { date: '2026-01-06', time_slot: '09:00-10:00', status: 'Absent' },
          { date: '2026-01-07', time_slot: null, status: 'Present' },
        ],
      },
      cie: [
        { component: 'IA1', marks_obtained: '18', marks_max: '25' },
        { component: 'IA2', marks_obtained: 'AB', marks_max: '25' },
      ],
    })
    // An empty list stays empty; the server then keeps what it already has (DS-05).
    expect(body.courses[1]!.cie).toEqual([])
  })

  it('leaves out a section the library did not read, rather than sending it empty', () => {
    const body = mapAcademics({ courses: [{ course_code: 'XX1', sem_id: null }] })
    expect(body.courses[0]).toEqual({ course_code: 'XX1', sem_id: null })
  })

  it('maps the exam history field for field', () => {
    const history = sampleAcademicHistory()
    const body = mapAcademicHistory(history)
    expect(body).toEqual(JSON.parse(JSON.stringify(history)))
    expect(Object.keys(body).sort()).toEqual(['backlog_credits', 'backlogs', 'cumulative', 'portal_updated_on', 'semesters'])
  })

  it('carries only the fields the server schema has, even when the stored data has more', () => {
    const academics = sampleAcademics() as unknown as { courses: Record<string, unknown>[] }
    Object.assign(academics.courses[0]!, { usn: '1XX00YY000', student_name: 'A Student', extra: 1, attendance: { ...(academics.courses[0]!.attendance as object), email: 'x@example.com' } })
    const history = sampleAcademicHistory() as unknown as Record<string, unknown>
    Object.assign(history, { name: 'A Student', photo: 'data', semester: 4 })
    const built = buildPushBody(input({ data: { academics: { savedAt: FETCHED, value: academics as never }, academic_history: { savedAt: FETCHED, value: history as never } } }))
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const text = JSON.stringify(built.body)
    for (const leaked of ['1XX00YY000', 'A Student', 'x@example.com', '"extra"', '"photo"']) expect(text).not.toContain(leaked)
  })

  it('contains no key the server treats as an identity field, at any depth', () => {
    const built = buildPushBody(input())
    if (!built.ok) throw new Error('expected a body')
    for (const key of keysDeep(built.body)) {
      expect(SERVER_IDENTITY_KEYS).not.toContain(key.toLowerCase().replace(/[^a-z0-9]/g, ''))
    }
  })

  it('sends only the data sets that were ticked', () => {
    const only = buildPushBody(input({ selection: ['academic_history'] }))
    if (!only.ok) throw new Error('expected a body')
    expect(only.body).not.toHaveProperty('academics')
    expect(only.body).toHaveProperty('academic_history')
    const other = buildPushBody(input({ selection: ['academics'] }))
    if (!other.ok) throw new Error('expected a body')
    expect(other.body).not.toHaveProperty('academic_history')
  })

  it('can never send the fee profile or anything else not in DS-03', () => {
    expect([...PUSHABLE_DATASETS]).toEqual(['academics', 'academic_history'])
    const data = { academics: { savedAt: FETCHED, value: sampleAcademics() }, fee_profile: { savedAt: FETCHED, value: { email: 'e@example.com' } } }
    const built = buildPushBody(input({ selection: ['fee_profile', 'academics'] as never, data: data as never }))
    if (!built.ok) throw new Error('expected a body')
    expect(JSON.stringify(built.body)).not.toContain('e@example.com')
    expect(Object.keys(built.body)).not.toContain('fee_profile')
    const alone = buildPushBody(input({ selection: ['fee_profile'] as never, data: data as never }))
    expect(alone).toMatchObject({ ok: false, error: 'nothing_selected' })
  })

  it('uses the oldest time of the chosen data sets as scraped_at', () => {
    const older = new Date('2026-11-30T12:00:00Z')
    const both = buildPushBody(input({ data: { academics: { savedAt: FETCHED, value: sampleAcademics() }, academic_history: { savedAt: older, value: sampleAcademicHistory() } } }))
    if (!both.ok) throw new Error('expected a body')
    expect(both.body.scraped_at).toBe(older.toISOString())
    const one = buildPushBody(input({ selection: ['academics'], data: { academics: { savedAt: FETCHED, value: sampleAcademics() }, academic_history: { savedAt: older, value: sampleAcademicHistory() } } }))
    if (!one.ok) throw new Error('expected a body')
    expect(one.body.scraped_at).toBe(FETCHED.toISOString())
  })

  it('does not report a time later than now (a clock set back after a fetch)', () => {
    const future = new Date('2026-12-01T12:00:00Z')
    const built = buildPushBody(input({ selection: ['academics'], data: { academics: { savedAt: future, value: sampleAcademics() } } }))
    if (!built.ok) throw new Error('expected a body')
    expect(built.body.scraped_at).toBe(NOW.toISOString())
  })

  it('says to fetch again when the records are about to be too old for the server', () => {
    const old = new Date(NOW.getTime() - 7 * 24 * 3600 * 1000 + 60 * 1000)
    expect(buildPushBody(input({ selection: ['academics'], data: { academics: { savedAt: old, value: sampleAcademics() } } }))).toMatchObject({ ok: false, error: 'data_too_old', message: expect.stringMatching(/Fetch them again/) })
    const fine = new Date(NOW.getTime() - 6 * 24 * 3600 * 1000)
    expect(buildPushBody(input({ selection: ['academics'], data: { academics: { savedAt: fine, value: sampleAcademics() } } })).ok).toBe(true)
  })

  it('says what is missing when a ticked set was never fetched, and when nothing is ticked', () => {
    expect(buildPushBody(input({ data: { academics: { savedAt: FETCHED, value: sampleAcademics() } } }))).toMatchObject({ ok: false, error: 'nothing_to_send', message: expect.stringMatching(/exam history/) })
    expect(buildPushBody(input({ selection: [] }))).toMatchObject({ ok: false, error: 'nothing_selected' })
  })

  it('refuses a body over the server\'s 900 KiB limit instead of sending it', () => {
    const huge = sampleAcademics()
    huge.courses[0]!.attendance!.records = Array.from({ length: 30_000 }, (_, i) => ({ date: '2026-01-05', time_slot: `slot-${i}-xxxxxxxxxx`, status: 'Present' }))
    expect(buildPushBody(input({ selection: ['academics'], data: { academics: { savedAt: FETCHED, value: huge } } }))).toMatchObject({ ok: false, error: 'too_large' })
  })

  it('counts what a send holds, for the window', () => {
    const summary = summarizeParts(buildParts(['academics', 'academic_history'], { academics: sampleAcademics(), academic_history: sampleAcademicHistory() }))
    expect(summary.academics).toEqual({ courses: 2, courseCodes: ['XX101', 'XX102'], attendanceRecords: 4, cieMarks: 2 })
    expect(summary.academicHistory).toMatchObject({ sessions: 1, backlogs: 1 })
    expect(summarizeParts({})).toEqual({ academics: null, academicHistory: null })
  })

  it('tolerates odd stored values by sending null, so the server decides', () => {
    const odd = { courses: [{ course_code: 'XX1', sem_id: '9001', attendance: { percentage: NaN, total_present: 'x', total_absent: null, still_to_go: undefined, records: 'no' } }] }
    const body = mapAcademics(odd as never)
    expect(body.courses[0]).toEqual({ course_code: 'XX1', sem_id: null, attendance: { percentage: null, total_present: null, total_absent: null, still_to_go: null, records: [] } })
  })

  it('reports the library version of the vendored tarball', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> }
    expect(pkg.dependencies['msrit-scraper']).toBe(`file:vendor/msrit-scraper-${LIBRARY_VERSION}.tgz`)
  })
})
