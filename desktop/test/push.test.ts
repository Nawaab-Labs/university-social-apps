import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { SendHistoryStore } from '../src/main/desktop/historyStore'
import { parseSendAnswer, PushController, type PushDeps } from '../src/main/desktop/push'
import { ResultStore } from '../src/main/resultStore'
import { SettingsStore } from '../src/main/settings'
import { aesCipher, useTempDir } from './helpers'
import { sampleAcademicHistory, sampleAcademics } from './fixtures'
import { json, SESSION_TOKEN } from './googleHelpers'
import { emptyLeftOut } from '../src/shared/pushBody'

const OK_ANSWER = {
  received_at: '2026-12-01T10:00:05.000Z',
  stored: { course_records: [{ offering_id: 'XX101-9001', course_code: 'XX101' }], academic_history: true },
  rejected: [{ kind: 'course', offering_id: 'XX102-9002', course_code: 'XX102', reason: 'unknown_offering' }],
  dropped_fields: ['academics.courses[].extra'],
}

describe('sending', () => {
  const tmp = useTempDir()
  let builds = 0

  async function build(
    options: { answer?: () => Response | Promise<Response>; signedIn?: boolean; visible?: boolean; scraping?: boolean; seed?: boolean; cipherAvailable?: boolean; platform?: PushDeps['platform'] } = {},
  ) {
    // Each build has its own folder and key, so two builds in one test never read each other's files.
    const dir = join(tmp.path(), String(++builds))
    const base = aesCipher()
    const cipher = { ...base, isAvailable: async () => (seeding ? true : (options.cipherAvailable ?? true)) }
    let seeding = true
    const store = new ResultStore({ cipher, filePath: join(dir, 'results.bin'), now: () => new Date('2026-12-01T09:30:00Z') })
    if (options.seed !== false) {
      await store.save('academics', sampleAcademics())
      await store.save('academic_history', sampleAcademicHistory())
    }
    seeding = false
    const settings = new SettingsStore(join(dir, 'settings.json'))
    const history = new SendHistoryStore(base, join(dir, 'send-history.bin'))
    const requests: { url: string; init: RequestInit }[] = []
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, init })
      return options.answer ? options.answer() : json(200, OK_ANSWER)
    })
    const account = { token: vi.fn(async () => (options.signedIn === false ? null : SESSION_TOKEN)), sessionEnded: vi.fn(async () => undefined) }
    const onChange = vi.fn()
    const controller = new PushController({
      account,
      store,
      settings,
      history,
      cipher,
      fetch: fetchImpl,
      appVersion: '0.1.0-test',
      platform: options.platform === undefined ? 'macos' : options.platform,
      libraryVersion: '0.1.0',
      isWindowVisible: () => options.visible ?? true,
      scrapeRunning: () => options.scraping ?? false,
      onChange,
      now: () => new Date('2026-12-01T10:00:00Z'),
    })
    return { controller, requests, fetchImpl, account, history, settings, store, onChange }
  }
  const BOTH = { datasets: ['academics', 'academic_history'] }

  it('posts the chosen data to the API host with the session as Bearer, and shows what the server stored', async () => {
    const t = await build()
    const result = await t.controller.send(BOTH)
    expect(result).toEqual({
      ok: true,
      outcome: {
        receivedAt: '2026-12-01T10:00:05.000Z',
        datasets: ['academics', 'academic_history'],
        storedCourses: ['XX101'],
        historyStored: true,
        rejected: [{ kind: 'course', courseCode: 'XX102', reason: 'unknown_offering', message: expect.stringMatching(/do not have this course/) }],
        droppedFields: ['academics.courses[].extra'],
        leftOut: emptyLeftOut(),
      },
    })
    expect(t.requests).toHaveLength(1)
    const [{ url, init }] = t.requests as [{ url: string; init: RequestInit }]
    expect(url).toBe('https://api.university.nawaablabs.com/api/v1/desktop/academics')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SESSION_TOKEN}`)
    expect(init.redirect).toBe('error')
    const sent = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(Object.keys(sent).sort()).toEqual(['academic_history', 'academics', 'client', 'schema_version', 'scraped_at'])
    expect(sent.scraped_at).toBe('2026-12-01T09:30:00.000Z')
  })

  it('sends only what was ticked, and remembers the choice', async () => {
    const t = await build()
    await t.controller.send({ datasets: ['academic_history'] })
    const sent = JSON.parse(String(t.requests[0]!.init.body)) as Record<string, unknown>
    expect(sent).not.toHaveProperty('academics')
    expect((await t.settings.get()).sendSelection).toEqual(['academic_history'])
  })

  it('leaves out what the server would refuse the whole send for, and reports it as counts in the answer and the history', async () => {
    const t = await build()
    const odd = sampleAcademics()
    odd.courses.push({ course_code: '', sem_id: 1 })
    odd.courses[0]!.attendance!.records.push({ date: 'not-a-date', time_slot: null, status: 'Present' })
    await t.store.save('academics', odd)
    const result = await t.controller.send({ datasets: ['academics'] })
    expect(result).toMatchObject({ ok: true, outcome: { leftOut: { courses: 1, attendanceRows: 1, cieRows: 0, valuesCleared: 0 } } })
    const sent = JSON.parse(String(t.requests[0]!.init.body)) as { academics: { courses: { course_code: string }[] } }
    expect(sent.academics.courses.map((c) => c.course_code)).toEqual(['XX101', 'XX102'])
    expect(JSON.stringify(sent)).not.toContain('not-a-date')
    expect((await t.history.list())[0]).toMatchObject({ result: 'sent', leftOut: 2 })
  })

  it('writes a history line with counts only', async () => {
    const t = await build()
    await t.controller.send(BOTH)
    expect(await t.history.list()).toEqual([
      { at: '2026-12-01T10:00:00.000Z', datasets: ['academics', 'academic_history'], result: 'sent', coursesStored: 1, historyStored: true, rejected: 1, droppedFields: 1, leftOut: 0 },
    ])
  })

  describe('nothing is sent unless', () => {
    it('the window is showing', async () => {
      const t = await build({ visible: false })
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'window_hidden' })
      expect(t.fetchImpl).not.toHaveBeenCalled()
    })

    it('something is ticked, and only data sets DS-03 allows', async () => {
      const t = await build()
      for (const request of [{ datasets: [] }, { datasets: ['fee_profile'] }, { datasets: ['photo', 'name'] }, {}, null, 'academics', { datasets: 'academics' }]) {
        expect(await t.controller.send(request)).toMatchObject({ ok: false, error: 'nothing_selected' })
      }
      expect(t.fetchImpl).not.toHaveBeenCalled()
    })

    it('there is no other send, even one that arrives in the same instant (a double click)', async () => {
      const t = await build()
      const [first, second] = await Promise.all([t.controller.send(BOTH), t.controller.send(BOTH)])
      expect([first.ok, second.ok].sort()).toEqual([false, true])
      expect([first, second].find((r) => !r.ok)).toMatchObject({ error: 'send_busy' })
      expect(t.fetchImpl).toHaveBeenCalledTimes(1)
      expect(await t.history.list()).toHaveLength(1)
      expect(t.controller.sending).toBe(false)
      // And one after it finished is a new send.
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: true })
      expect(t.fetchImpl).toHaveBeenCalledTimes(2)
    })

    it('the student is signed in', async () => {
      const t = await build({ signedIn: false })
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'not_signed_in', message: expect.stringMatching(/Sign in/) })
      expect(t.fetchImpl).not.toHaveBeenCalled()
    })

    it('there is something stored to send', async () => {
      const t = await build({ seed: false })
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'nothing_to_send' })
      expect(t.fetchImpl).not.toHaveBeenCalled()
    })

    it('no fetch is running, and no other send', async () => {
      const busy = await build({ scraping: true })
      expect(await busy.controller.send(BOTH)).toMatchObject({ ok: false, error: 'scrape_running' })
      let release!: () => void
      const hold = new Promise<void>((resolve) => (release = resolve))
      const t = await build({ answer: async () => (await hold, json(200, OK_ANSWER)) })
      const first = t.controller.send(BOTH)
      await vi.waitFor(() => expect(t.fetchImpl).toHaveBeenCalled())
      expect(t.controller.sending).toBe(true)
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'send_busy' })
      release()
      expect(await first).toMatchObject({ ok: true })
      expect(t.controller.sending).toBe(false)
    })

    it('there is a keychain, and a platform the server knows', async () => {
      expect(await (await build({ cipherAvailable: false })).controller.send(BOTH)).toMatchObject({ ok: false, error: 'secure_storage_unavailable' })
      const odd = await build({ platform: null })
      expect(await odd.controller.send(BOTH)).toMatchObject({ ok: false })
      expect(odd.fetchImpl).not.toHaveBeenCalled()
    })
  })

  describe('what the server says', () => {
    it('401: signs the student out here and says to sign in again', async () => {
      const t = await build({ answer: () => json(401, { error: 'Sign in required' }) })
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'session_ended', message: expect.stringMatching(/Sign in again/) })
      expect(t.account.sessionEnded).toHaveBeenCalled()
      expect(await t.history.list()).toEqual([])
    })

    it('503: sending is switched off, nothing sent, nothing recorded, session kept', async () => {
      const t = await build({ answer: () => json(503, { error: 'disabled' }) })
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'switched_off', message: expect.stringMatching(/switched off.*Nothing was sent/s) })
      expect(t.account.sessionEnded).not.toHaveBeenCalled()
      expect(await t.history.list()).toEqual([])
    })

    it('429: says how long to wait, from Retry-After', async () => {
      const t = await build({ answer: () => json(429, { error: 'rate_limited', retry_after: 60 }, { 'Retry-After': '45' }) })
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'rate_limited', message: expect.stringMatching(/about 45 seconds/) })
      expect(await t.history.list()).toEqual([])
    })

    it('429: falls back to the body, then to a minute', async () => {
      const fromBody = await build({ answer: () => json(429, { error: 'rate_limited', retry_after: 600 }) })
      expect(await fromBody.controller.send(BOTH)).toMatchObject({ message: expect.stringMatching(/about 10 minutes/) })
      const none = await build({ answer: () => json(429, null) })
      expect(await none.controller.send(BOTH)).toMatchObject({ message: expect.stringMatching(/about 60 seconds/) })
    })

    it('422 identity fields: refused, recorded as refused, and says it is a bug', async () => {
      const t = await build({ answer: () => json(422, { error: 'identity_fields_not_accepted', fields: ['usn'] }) })
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'refused', message: expect.stringMatching(/bug/) })
      expect(await t.history.list()).toEqual([
        { at: '2026-12-01T10:00:00.000Z', datasets: ['academics', 'academic_history'], result: 'refused', coursesStored: 0, historyStored: false, rejected: 0, droppedFields: 0, leftOut: 0, refusal: 'identity_fields_not_accepted' },
      ])
    })

    it('422 schema and clock codes get their own words', async () => {
      const old = await build({ answer: () => json(422, { error: 'scraped_at_too_old' }) })
      expect(await old.controller.send(BOTH)).toMatchObject({ error: 'data_too_old' })
      const future = await build({ answer: () => json(422, { error: 'scraped_at_in_future' }) })
      expect(await future.controller.send(BOTH)).toMatchObject({ message: expect.stringMatching(/clock/) })
      const schema = await build({ answer: () => json(422, { error: 'schema_invalid', issues: [{ path: 'academics.courses[].sem_id', code: 'invalid_type' }] }) })
      expect(await schema.controller.send(BOTH)).toMatchObject({ error: 'refused' })
      expect((await schema.history.list())[0]).toMatchObject({ result: 'refused', refusal: 'schema_invalid' })
    })

    it('413 and 400 are refusals too; 5xx and 410 are not recorded', async () => {
      const big = await build({ answer: () => json(413, { error: 'payload_too_large', max_bytes: 921600 }) })
      expect(await big.controller.send(BOTH)).toMatchObject({ error: 'too_large' })
      expect((await big.history.list())[0]).toMatchObject({ result: 'refused', refusal: 'payload_too_large' })
      const down = await build({ answer: () => json(500, { error: 'boom BOOM' }) })
      const result = await down.controller.send(BOTH)
      expect(result).toMatchObject({ ok: false, error: 'failed' })
      expect(JSON.stringify(result)).not.toContain('BOOM')
      expect(await down.history.list()).toEqual([])
    })

    it('a network failure: says so, nothing recorded', async () => {
      const t = await build({
        answer: () => {
          throw new TypeError('fetch failed')
        },
      })
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'network', message: expect.stringMatching(/Nothing was sent/) })
      expect(await t.history.list()).toEqual([])
    })

    it('an answer the app cannot read: says the records may have been stored, and the history says it was sent', async () => {
      const t = await build({ answer: () => json(200, { hello: 'world' }) })
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'failed', message: expect.stringMatching(/may have been stored/) })
      expect(await t.history.list()).toEqual([
        { at: '2026-12-01T10:00:00.000Z', datasets: ['academics', 'academic_history'], result: 'sent_unreadable', coursesStored: 0, historyStored: false, rejected: 0, droppedFields: 0, leftOut: 0 },
      ])
    })

    it('401 still says "sign in again" when forgetting the session here fails', async () => {
      const t = await build({ answer: () => json(401, { error: 'Sign in required' }) })
      t.account.sessionEnded.mockRejectedValue(Object.assign(new Error('EACCES: /private/path'), { name: 'Error' }))
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: false, error: 'session_ended', message: expect.stringMatching(/Sign in again/) })
      expect(JSON.stringify(quiet.mock.calls)).not.toContain('/private/path')
      quiet.mockRestore()
      expect(t.controller.sending).toBe(false)
    })

    it('keeps the history even if it cannot be written, and still shows the answer', async () => {
      const t = await build()
      vi.spyOn(t.history, 'add').mockRejectedValue(new Error('disk full'))
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      expect(await t.controller.send(BOTH)).toMatchObject({ ok: true })
      quiet.mockRestore()
    })
  })

  it('tells the window when it starts and ends, so it can show "sending"', async () => {
    const t = await build()
    await t.controller.send(BOTH)
    expect(t.onChange.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('never logs a token, a mark or a code', async () => {
    const t = await build({ answer: () => json(500, null) })
    const spies = [vi.spyOn(console, 'error'), vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'info')]
    await t.controller.send(BOTH)
    const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls))
    expect(logged).not.toContain(SESSION_TOKEN)
    expect(logged).not.toContain('XX101')
    spies.forEach((spy) => spy.mockRestore())
  })
})

describe('reading the server\'s answer', () => {
  it('keeps short codes and plain text only', () => {
    const outcome = parseSendAnswer(
      {
        received_at: '2026-12-01T10:00:05Z',
        stored: { course_records: [{ course_code: 'XX101' }, { course_code: '<img src=x>' }, 7, null], academic_history: false },
        rejected: [
          { kind: 'academic_history', reason: 'older_than_stored' },
          { kind: 'course', course_code: 'XX2', reason: 'Some <b>other</b> reason' },
          { kind: 'other', reason: 'x' },
          'text',
        ],
        dropped_fields: ['a.b[]', 'x'.repeat(100), 3, 'evil name<script>'],
      },
      ['academics'],
      emptyLeftOut(),
    )
    expect(outcome).toEqual({
      receivedAt: '2026-12-01T10:00:05.000Z',
      datasets: ['academics'],
      storedCourses: ['XX101', '?img?src?x?'],
      historyStored: false,
      rejected: [
        { kind: 'academic_history', courseCode: null, reason: 'older_than_stored', message: expect.stringMatching(/newer copy/) },
        { kind: 'course', courseCode: 'XX2', reason: 'unknown', message: 'The server did not store this.' },
      ],
      droppedFields: ['a.b[]', 'evil?name?script?'],
      leftOut: emptyLeftOut(),
    })
  })

  it('refuses anything that is not the answer shape', () => {
    for (const body of [null, 'x', [], {}, { stored: {}, rejected: [] }, { stored: { course_records: [], academic_history: 'yes' }, rejected: [] }, { stored: { course_records: [], academic_history: true }, rejected: 'no' }]) {
      expect(parseSendAnswer(body, ['academics'], emptyLeftOut())).toBeNull()
    }
  })
})
