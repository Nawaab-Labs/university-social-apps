import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { buildPushBody } from '../src/main/desktop/push'
import { LIBRARY_VERSION } from '../src/main/scraper/version'
import { PUSHABLE_DATASETS } from '../src/shared/datasets'
import { buildParts, describeLeftOut, emptyLeftOut, leftOutTotal, mapAcademicHistory, mapAcademics, summarizeParts, type LeftOut } from '../src/shared/pushBody'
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
    // Within every list limit and still too big: 50 courses of 2000 entries each.
    const huge = {
      courses: Array.from({ length: 50 }, (_, c) => ({
        course_code: `XX${c}`,
        sem_id: c,
        attendance: {
          percentage: 80,
          total_present: 1,
          total_absent: 1,
          still_to_go: 1,
          records: Array.from({ length: 2000 }, (_, i) => ({ date: '2026-01-05', time_slot: `slot-${i}-xxxxxxxxxxxxxxxxxxxxxxxxxxxx`.slice(0, 40), status: 'Present' })),
        },
      })),
    }
    expect(buildPushBody(input({ selection: ['academics'], data: { academics: { savedAt: FETCHED, value: huge } } }))).toMatchObject({ ok: false, error: 'too_large' })
  })

  it('counts what a send holds, for the window', () => {
    const summary = summarizeParts(buildParts(['academics', 'academic_history'], { academics: sampleAcademics(), academic_history: sampleAcademicHistory() }).parts)
    expect(summary.academics).toEqual({ courses: 2, courseCodes: ['XX101', 'XX102'], attendanceRecords: 4, cieMarks: 2 })
    expect(summary.academicHistory).toMatchObject({ sessions: 1, backlogs: 1 })
    expect(summarizeParts({})).toEqual({ academics: null, academicHistory: null })
  })

  it('tolerates odd stored values by sending null, so the server decides', () => {
    const odd = { courses: [{ course_code: 'XX1', sem_id: '9001', attendance: { percentage: NaN, total_present: 'x', total_absent: null, still_to_go: undefined, records: 'no' } }] }
    const body = mapAcademics(odd as never)
    expect(body.courses[0]).toEqual({ course_code: 'XX1', sem_id: null, attendance: { percentage: null, total_present: null, total_absent: null, still_to_go: null, records: [] } })
  })

  it('reports the exact dependency pin and installed npm package version', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> }
    const installed = createRequire(import.meta.url)('msrit-scraper/package.json') as { version: string }
    expect(pkg.dependencies['msrit-scraper']).toBe(LIBRARY_VERSION)
    expect(installed.version).toBe(LIBRARY_VERSION)
  })
})

// ---- the server's bounds -----------------------------------------------------------------------------------------------

/** A hand-written copy of the server's zod schema (`academicsPush.ts`), returning the paths that would get a 422. */
function schemaProblems(body: { academics?: ReturnType<typeof mapAcademics>; academic_history?: ReturnType<typeof mapAcademicHistory> }): string[] {
  const bad: string[] = []
  const str = (path: string, v: unknown, min: number, max: number, nullable: boolean) => {
    if (v === null && nullable) return
    if (typeof v !== 'string' || v.length < min || v.length > max) bad.push(path)
  }
  const num = (path: string, v: unknown, min: number, max: number, int: boolean) => {
    if (v === null) return
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (int && !Number.isInteger(v))) bad.push(path)
  }
  const date = (path: string, v: unknown, nullable: boolean) => {
    if (v === null && nullable) return
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !new Date(`${v}T00:00:00Z`).toISOString().startsWith(v)) bad.push(path)
  }
  const max = (path: string, list: unknown[], limit: number) => {
    if (list.length > limit) bad.push(`${path}.length`)
  }
  if (body.academics) {
    max('courses', body.academics.courses, 50)
    for (const course of body.academics.courses) {
      str('course_code', course.course_code, 1, 40, false)
      num('sem_id', course.sem_id, 0, Infinity, true)
      if (course.attendance) {
        for (const key of ['total_present', 'total_absent', 'still_to_go'] as const) num(key, course.attendance[key], 0, Infinity, true)
        num('percentage', course.attendance.percentage, 0, 100, false)
        max('records', course.attendance.records, 2000)
        for (const row of course.attendance.records) {
          date('date', row.date, false)
          str('time_slot', row.time_slot, 1, 40, true)
          if (!/^(present|absent)$/i.test(row.status)) bad.push('status')
        }
      }
      max('cie', course.cie ?? [], 50)
      for (const mark of course.cie ?? []) {
        str('component', mark.component, 1, 100, false)
        str('marks_obtained', mark.marks_obtained, 0, 40, false)
        str('marks_max', mark.marks_max, 1, 40, true) // the server allows 0 to 40 here; empty is mapped to null, so this is stricter
      }
    }
  }
  if (body.academic_history) {
    const h = body.academic_history
    num('cumulative.credits_earned', h.cumulative.credits_earned, 0, 1000, false)
    num('cumulative.credits_remaining', h.cumulative.credits_remaining, 0, 1000, false)
    num('cumulative.cgpa', h.cumulative.cgpa, 0, 100, false)
    max('backlogs', h.backlogs, 100)
    for (const b of h.backlogs) {
      str('backlog.course_code', b.course_code, 1, 40, true)
      str('backlog.course_name', b.course_name, 1, 200, true)
      if (b.course_kind !== null && b.course_kind !== 'theory' && b.course_kind !== 'practical') bad.push('course_kind')
      num('credits', b.credits, 0, 100, false)
      num('attempts', b.attempts, 0, 50, true)
    }
    num('backlog_credits', h.backlog_credits, 0, 1000, false)
    date('portal_updated_on', h.portal_updated_on, true)
    max('semesters', h.semesters, 30)
    for (const s of h.semesters) {
      str('term', s.term, 1, 120, false)
      if (s.parity !== null && s.parity !== 'odd' && s.parity !== 'even') bad.push('parity')
      num('year', s.year, 1900, 2200, true)
      num('month', s.month, 1, 12, true)
      num('s.credits_registered', s.credits_registered, 0, 500, false)
      num('s.credits_earned', s.credits_earned, 0, 500, false)
      num('sgpa', s.sgpa, 0, 100, false)
      num('cgpa', s.cgpa, 0, 100, false)
      max('session.courses', s.courses, 40)
      for (const c of s.courses) {
        str('result.course_code', c.course_code, 1, 40, false)
        str('course_name', c.course_name, 1, 200, true)
        str('grade', c.grade, 1, 10, true)
        for (const key of ['credits_registered', 'credits_earned', 'gpa'] as const) num(`result.${key}`, c[key], 0, 100, false)
      }
    }
  }
  return bad
}

describe('the server\'s bounds (one bad value gets the whole send refused with 422)', () => {
  const academics = (course: Record<string, unknown>) => ({ courses: [{ course_code: 'XX1', sem_id: 1, ...course }] })
  const row = (overrides: Record<string, unknown> = {}) => ({ date: '2026-01-05', time_slot: '09:00-10:00', status: 'Present', ...overrides })
  const attendance = (records: unknown[]) => ({ percentage: 80, total_present: 1, total_absent: 1, still_to_go: 1, records })
  const run = (value: unknown): { body: ReturnType<typeof mapAcademics>; left: LeftOut } => {
    const left = emptyLeftOut()
    return { body: mapAcademics(value as never, left), left }
  }
  const history = (overrides: Record<string, unknown>) => ({ ...sampleAcademicHistory(), ...overrides })
  const runHistory = (value: unknown) => {
    const left = emptyLeftOut()
    return { body: mapAcademicHistory(value as never, left), left }
  }
  const session = (overrides: Record<string, unknown> = {}) => ({ ...sampleAcademicHistory().semesters[0]!, ...overrides })

  it('sends clean data untouched, with nothing left out', () => {
    const { left } = run(sampleAcademics())
    expect(leftOutTotal(left)).toBe(0)
    expect(leftOutTotal(runHistory(sampleAcademicHistory()).left)).toBe(0)
    expect(describeLeftOut(left)).toEqual([])
  })

  it('keeps at most 50 courses', () => {
    const many = { courses: Array.from({ length: 53 }, (_, i) => ({ course_code: `C${i}`, sem_id: 1 })) }
    const { body, left } = run(many)
    expect(body.courses).toHaveLength(50)
    expect(body.courses[49]!.course_code).toBe('C49')
    expect(left.courses).toBe(3)
  })

  it('leaves out a course with no usable code (missing, empty, over 40 characters, not text)', () => {
    const { body, left } = run({ courses: [{ course_code: '' }, { course_code: 'x'.repeat(41) }, { course_code: 7 }, { course_code: null }, { course_code: 'OK' }, 'text', null] })
    expect(body.courses.map((c) => c.course_code)).toEqual(['OK'])
    expect(left.courses).toBe(6)
  })

  it('keeps at most 2000 attendance entries per course', () => {
    const { body, left } = run(academics({ attendance: attendance(Array.from({ length: 2003 }, () => row())) }))
    expect(body.courses[0]!.attendance!.records).toHaveLength(2000)
    expect(left.attendanceRows).toBe(3)
  })

  it('leaves out attendance entries with a bad date or a status other than present/absent, and keeps any case', () => {
    const rows = [row(), row({ date: '2026-02-30' }), row({ date: '05-01-2026' }), row({ date: null }), row({ status: 'Leave' }), row({ status: '' }), row({ status: 'ABSENT' }), row({ status: 'present' }), row({ status: null })]
    const { body, left } = run(academics({ attendance: attendance(rows) }))
    expect(body.courses[0]!.attendance!.records.map((r) => r.status)).toEqual(['Present', 'ABSENT', 'present'])
    expect(left.attendanceRows).toBe(6)
  })

  it('maps an empty time slot to null, and a slot over 40 characters to null (counted), keeping the entry', () => {
    const { body, left } = run(academics({ attendance: attendance([row({ time_slot: '' }), row({ time_slot: 'x'.repeat(41) }), row({ time_slot: null }), row({ time_slot: 'x'.repeat(40) })]) }))
    expect(body.courses[0]!.attendance!.records.map((r) => r.time_slot)).toEqual([null, null, null, 'x'.repeat(40)])
    expect(left.attendanceRows).toBe(0)
    expect(left.valuesCleared).toBe(1)
  })

  it('keeps at most 50 CIE marks per course', () => {
    const { body, left } = run(academics({ cie: Array.from({ length: 52 }, (_, i) => ({ component: `IA${i}`, marks_obtained: '1', marks_max: '2' })) }))
    expect(body.courses[0]!.cie).toHaveLength(50)
    expect(left.cieRows).toBe(2)
  })

  it('leaves out a CIE mark with no component, or marks that are not text within 40 characters; allows empty marks', () => {
    const marks = [
      { component: '', marks_obtained: '1', marks_max: '2' },
      { component: 'c'.repeat(101), marks_obtained: '1', marks_max: '2' },
      { component: 'IA1', marks_obtained: 'x'.repeat(41), marks_max: '2' },
      { component: 'IA2', marks_obtained: null, marks_max: '2' },
      { component: 'IA3', marks_obtained: '', marks_max: '2' },
      { component: 'IA4', marks_obtained: 18, marks_max: '25' },
      { component: 'IA5', marks_obtained: 'AB', marks_max: '' },
      { component: 'IA6', marks_obtained: '1', marks_max: 'x'.repeat(41) },
    ]
    const { body, left } = run(academics({ cie: marks }))
    expect(body.courses[0]!.cie).toEqual([
      { component: 'IA3', marks_obtained: '', marks_max: '2' },
      { component: 'IA4', marks_obtained: '18', marks_max: '25' },
      { component: 'IA5', marks_obtained: 'AB', marks_max: null },
      { component: 'IA6', marks_obtained: '1', marks_max: null },
    ])
    expect(left.cieRows).toBe(4)
    expect(left.valuesCleared).toBe(1)
  })

  it('clears numbers outside the server\'s ranges instead of losing the row', () => {
    const { body, left } = run(academics({ sem_id: -1, attendance: { percentage: 140, total_present: 1.5, total_absent: -2, still_to_go: 'x', records: [] } }))
    expect(body.courses[0]).toMatchObject({ sem_id: null, attendance: { percentage: null, total_present: null, total_absent: null, still_to_go: null } })
    expect(left.valuesCleared).toBe(5)
    expect(left.courses).toBe(0)
  })

  it('keeps at most 30 exam sessions, and leaves out one with no term', () => {
    const sessions = [...Array.from({ length: 31 }, (_, i) => session({ term: `T${i}` })), session({ term: '' }), session({ term: 't'.repeat(121) })]
    const { body, left } = runHistory(history({ semesters: sessions }))
    expect(body.semesters).toHaveLength(30)
    expect(left.sessions).toBe(1 + 2)
  })

  it('keeps at most 40 course results per session, and leaves out one with no code', () => {
    const result = { course_code: 'XX1', course_name: 'N', credits_registered: 4, credits_earned: 4, gpa: 9, grade: 'A', audited: false }
    const results = [...Array.from({ length: 41 }, () => result), { ...result, course_code: '' }, { ...result, course_code: 'c'.repeat(41) }]
    const { body, left } = runHistory(history({ semesters: [session({ courses: results })] }))
    expect(body.semesters[0]!.courses).toHaveLength(40)
    expect(left.sessionCourses).toBe(1 + 2)
  })

  it('maps an empty course name or grade to null, and clears a too long one (counted)', () => {
    const result = { course_code: 'XX1', credits_registered: 4, credits_earned: 4, gpa: 9, audited: false }
    const { body, left } = runHistory(history({ semesters: [session({ courses: [{ ...result, course_name: '', grade: '' }, { ...result, course_name: 'n'.repeat(201), grade: 'GRADE-TOO-LONG' }] })] }))
    expect(body.semesters[0]!.courses.map((c) => [c.course_name, c.grade])).toEqual([[null, null], [null, null]])
    expect(left.valuesCleared).toBe(2)
  })

  it('keeps at most 100 backlogs, and clears (does not lose) a backlog\'s bad values', () => {
    const backlogs = [
      ...Array.from({ length: 101 }, () => ({ course_code: 'XX1', course_kind: 'theory', course_name: 'N', credits: 3, attempts: 1 })),
      { course_code: '', course_kind: 'lab', course_name: '', credits: 500, attempts: 99 },
    ]
    const { body, left } = runHistory(history({ backlogs }))
    expect(body.backlogs).toHaveLength(100)
    expect(left.backlogs).toBe(2)
    const one = runHistory(history({ backlogs: [{ course_code: '', course_kind: 'lab', course_name: '', credits: 500, attempts: 99 }] }))
    expect(one.body.backlogs).toEqual([{ course_code: null, course_kind: null, course_name: null, credits: null, attempts: null }])
    expect(one.left.valuesCleared).toBe(3)
  })

  it('clears out-of-range history numbers and a bad portal date', () => {
    const { body, left } = runHistory(history({ cumulative: { credits_earned: 2000, credits_remaining: -1, cgpa: 101 }, backlog_credits: 1001, portal_updated_on: '2026-13-40' }))
    expect(body.cumulative).toEqual({ credits_earned: null, credits_remaining: null, cgpa: null })
    expect(body.backlog_credits).toBeNull()
    expect(body.portal_updated_on).toBeNull()
    expect(left.valuesCleared).toBe(5)
    const sessionOdd = runHistory(history({ semesters: [session({ year: 1800, month: 13, sgpa: 120, parity: 'both', credits_registered: 501 })] }))
    expect(sessionOdd.body.semesters[0]).toMatchObject({ year: null, month: null, sgpa: null, parity: null, credits_registered: null })
    expect(sessionOdd.left.valuesCleared).toBe(5)
  })

  it('never produces a body the server\'s schema would refuse, whatever it is given', () => {
    const hostile = {
      courses: [
        { course_code: '', sem_id: 'x', attendance: attendance([row({ date: 'never' }), row({ status: 'Leave' }), row({ time_slot: '' })]), cie: [{ component: '', marks_obtained: 'x', marks_max: 'y' }, { component: 'IA', marks_obtained: 3, marks_max: '' }] },
        { course_code: 'OK', sem_id: -4, attendance: { percentage: 500, total_present: 'many', total_absent: 2.5, still_to_go: -1, records: 'none' }, cie: 'none' },
        ...Array.from({ length: 60 }, (_, i) => ({ course_code: `C${i}`, sem_id: null, attendance: attendance(Array.from({ length: 2100 }, () => row())) })),
      ],
    }
    const hostileHistory = history({
      cumulative: { credits_earned: 'x', credits_remaining: 5000, cgpa: -3 },
      backlogs: Array.from({ length: 120 }, () => ({ course_code: 7, course_kind: 'lab', course_name: 'n'.repeat(500), credits: 'x', attempts: 1.5 })),
      semesters: Array.from({ length: 40 }, () => session({ term: 'T', courses: Array.from({ length: 45 }, () => ({ course_code: 'X', course_name: '', credits_registered: 1000, credits_earned: -1, gpa: 'a', grade: 'toolonggrade', audited: 'yes' })) })),
      portal_updated_on: 'soon',
    })
    const left = emptyLeftOut()
    const parts = { academics: mapAcademics(hostile as never, left), academic_history: mapAcademicHistory(hostileHistory as never, left) }
    expect(schemaProblems(parts)).toEqual([])
    expect(leftOutTotal(left)).toBeGreaterThan(0)
    // And clean sample data is accepted by the same check.
    expect(schemaProblems({ academics: mapAcademics(sampleAcademics()), academic_history: mapAcademicHistory(sampleAcademicHistory()) })).toEqual([])
  })

  it('reports what was left out in words and as a total, never as values', () => {
    const left = { ...emptyLeftOut(), courses: 1, attendanceRows: 2, cieRows: 1, valuesCleared: 3 }
    expect(leftOutTotal(left)).toBe(7)
    expect(describeLeftOut(left)).toEqual(['1 course', '2 attendance entries', '1 CIE mark', '3 single values'])
  })

  it('passes the counts through buildPushBody, per ticked data set only', () => {
    const odd = { courses: [{ course_code: '' }, { course_code: 'OK', sem_id: 1 }] }
    const built = buildPushBody(input({ selection: ['academics'], data: { academics: { savedAt: FETCHED, value: odd as never }, academic_history: { savedAt: FETCHED, value: { ...sampleAcademicHistory(), semesters: [{ term: '' }] } as never } } }))
    if (!built.ok) throw new Error('expected a body')
    expect(built.leftOut).toEqual({ ...emptyLeftOut(), courses: 1 })
    expect(JSON.stringify(built.leftOut)).not.toMatch(/OK/)
  })
})

