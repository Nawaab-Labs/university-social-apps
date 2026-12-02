import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortalCredentials } from '../src/main/credentials'
import { ScrapeController, type ScrapeControllerDeps } from '../src/main/scrapeController'
import { SecurityCodeTimeoutError } from '../src/main/scraper/errors'
import type { OcrRecognizer, ScrapeOptions, ScrapeResult, SecurityCodeRequest } from '../src/main/scraper/types'
import { DEFAULT_OCR_ENDPOINT, type OcrSettings } from '../src/shared/ipc'
import { sampleAcademicHistory, sampleAcademics } from './fixtures'

const CREDS: PortalCredentials = {
  usn: '1XX00YY000',
  dob: { dd: '07', mm: '03', yyyy: '2001' },
  secondFactor: { type: 'father_mobile', value: '58392716' },
}
const PNG = 'iVBORw0KGgo='
const MANUAL_OCR: OcrSettings = { mode: 'manual', provider: 'bundled', localConsent: 'pending', endpoint: DEFAULT_OCR_ENDPOINT }
const AUTOMATIC_OCR: OcrSettings = { mode: 'automatic', provider: 'external', localConsent: 'pending', endpoint: 'https://ocr.example.test/v1/ocr' }

/** A library whose `scrape` is a promise the test finishes by hand. */
function fakeLibrary() {
  let options!: ScrapeOptions
  let settle!: { resolve(result: ScrapeResult): void; reject(error: unknown): void }
  const scrape = vi.fn((given: ScrapeOptions) => {
    options = given
    return new Promise<ScrapeResult>((resolve, reject) => {
      settle = { resolve, reject }
      // Like the library, stop when the student cancels.
      given.signal?.addEventListener('abort', () => resolve({ schema_version: 1, errors: [{ stage: 'login', code: 'unknown', message: 'closed' }] }))
    })
  })
  return {
    scrape,
    get options() {
      return options
    },
    finish: (result: Partial<ScrapeResult> = {}) => settle.resolve({ schema_version: 1, errors: [], ...result }),
    throwError: (error: unknown) => settle.reject(error),
  }
}

function setup(overrides: Partial<ScrapeControllerDeps> = {}, credentials: PortalCredentials | null = CREDS) {
  const library = fakeLibrary()
  const saved: Record<string, unknown> = {}
  const onChange = vi.fn()
  const onCodeNeeded = vi.fn()
  const deps: ScrapeControllerDeps = {
    scrape: library.scrape,
    createOcrClient: vi.fn(() => async () => null),
    vault: { load: async () => credentials },
    store: {
      save: async (name, value) => {
        saved[name] = value
      },
    },
    settings: { get: async () => ({ diagnostics: false, ocr: MANUAL_OCR }) },
    cipher: { isAvailable: async () => true },
    findChrome: async () => '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    isWindowVisible: () => true,
    diagnosticsDir: '/tmp/diag',
    onChange,
    onCodeNeeded,
    now: () => new Date('2026-03-01T10:00:00Z'),
    ...overrides,
  }
  return { controller: new ScrapeController(deps), library, saved, onChange, onCodeNeeded }
}

function setupAutomatic(overrides: Partial<ScrapeControllerDeps> = {}) {
  let complete!: (code: string | null) => void
  let deny!: (error: Error) => void
  const recognize = vi.fn<OcrRecognizer>(
    () => new Promise((resolve, reject) => {
      complete = resolve
      deny = reject
    }),
  )
  const createOcrClient = vi.fn(() => recognize)
  const setupResult = setup({
    settings: { get: async () => ({ diagnostics: false, ocr: AUTOMATIC_OCR }) },
    createOcrClient,
    ...overrides,
  })
  return {
    ...setupResult,
    createOcrClient,
    recognize,
    complete: (code: string | null) => complete(code),
    deny: (error: Error) => deny(error),
  }
}

type Running = Extract<ScrapeController['state'], { phase: 'running' }>
const running = (controller: ScrapeController): Running => {
  const state = controller.state
  if (state.phase !== 'running') throw new Error('not running')
  return state
}

function codePrompt(controller: ScrapeController): NonNullable<Running['securityCode']> {
  const prompt = running(controller).securityCode
  if (!prompt) throw new Error('No security code prompt')
  return prompt
}
const last = (controller: ScrapeController) => {
  const state = controller.state
  if (state.phase !== 'idle' || !state.last) throw new Error('no result')
  return state.last
}

describe('starting a fetch', () => {
  afterEach(() => vi.restoreAllMocks())

  it('opens a visible Chrome (never headless) for academics and academic history, with the saved details', async () => {
    const { controller, library } = setup()
    expect(await controller.start({ feeProfile: false })).toEqual({ ok: true })
    expect(library.options.headless).toBe(false)
    expect(library.options.stages).toEqual(['academics', 'academic_history'])
    expect(library.options.credentials).toEqual(CREDS)
    expect(library.options.signal).toBeInstanceOf(AbortSignal)
    expect(library.options.diagnosticsDir).toBeUndefined()
    expect(library.options.log).toBeUndefined()
    expect(running(controller).steps.map((step) => step.id)).toEqual(['login', 'academics', 'academic_history'])
  })

  it('adds the fee profile only when the student ticked it', async () => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: true })
    expect(library.options.stages).toEqual(['fee_profile', 'academics', 'academic_history'])
  })

  it('never asks for the stages that must not leave the library (dashboard, photo, timetable, coe)', async () => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: true })
    expect(library.options.stages).not.toEqual(expect.arrayContaining(['dashboard']))
    for (const stage of ['dashboard', 'photo', 'timetable', 'coe']) expect(library.options.stages).not.toContain(stage)
  })

  it('turns diagnostics on only when the setting is on', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { controller, library } = setup({ settings: { get: async () => ({ diagnostics: true, ocr: MANUAL_OCR }) } })
    await controller.start({ feeProfile: false })
    expect(library.options.diagnosticsDir).toBe('/tmp/diag')
    library.options.log?.('INFO', 'quiet')
    library.options.log?.('WARN', 'loud')
    expect(error).toHaveBeenCalledTimes(1)
  })

  it('refuses when the app window is not showing: no background fetches', async () => {
    const { controller, library } = setup({ isWindowVisible: () => false })
    expect(await controller.start({ feeProfile: false })).toMatchObject({ ok: false, error: 'not_present' })
    expect(library.scrape).not.toHaveBeenCalled()
    expect(controller.running).toBe(false)
  })

  it('refuses without saved details, without Chrome, and without a keychain', async () => {
    const noDetails = setup({}, null)
    expect(await noDetails.controller.start({ feeProfile: false })).toMatchObject({ ok: false, error: 'no_credentials' })
    const noChrome = setup({ findChrome: async () => null })
    expect(await noChrome.controller.start({ feeProfile: false })).toMatchObject({ ok: false, error: 'chrome_not_installed', message: expect.stringContaining('google.com/chrome') })
    const noKeychain = setup({ cipher: { isAvailable: async () => false } })
    expect(await noKeychain.controller.start({ feeProfile: false })).toMatchObject({ ok: false, error: 'secure_storage_unavailable' })
    for (const { library, controller } of [noDetails, noChrome, noKeychain]) {
      expect(library.scrape).not.toHaveBeenCalled()
      expect(controller.running).toBe(false)
    }
  })

  it('allows one fetch at a time, even for two quick clicks', async () => {
    const { controller, library } = setup()
    const [first, second] = await Promise.all([controller.start({ feeProfile: false }), controller.start({ feeProfile: false })])
    expect([first.ok, second.ok].sort()).toEqual([false, true])
    expect(library.scrape).toHaveBeenCalledTimes(1)
    expect(await controller.start({ feeProfile: false })).toMatchObject({ ok: false, error: 'scrape_running' })
  })

  it('can start again once a fetch has ended', async () => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: false })
    library.finish()
    await controller.whenIdle()
    expect(await controller.start({ feeProfile: false })).toEqual({ ok: true })
  })
})

describe('progress', () => {
  it('follows the library’s stage and course callbacks', async () => {
    const { controller, library, onChange } = setup()
    await controller.start({ feeProfile: false })
    library.options.onStage?.('login')
    expect(running(controller).steps.map((s) => s.state)).toEqual(['running', 'pending', 'pending'])
    library.options.onStage?.('academics')
    library.options.onProgress?.({ stage: 'academics', done: 2, total: 6 })
    expect(running(controller).steps).toEqual([
      { id: 'login', state: 'done' },
      { id: 'academics', state: 'running', done: 2, total: 6 },
      { id: 'academic_history', state: 'pending' },
    ])
    library.options.onStage?.('something_else')
    library.options.onProgress?.({ stage: 'academics', done: Number.NaN, total: 1 })
    expect(running(controller).steps[1]).toMatchObject({ done: 2, total: 6 })
    expect(onChange).toHaveBeenCalled()
  })
})

describe('the security code', () => {
  const ask = (library: ReturnType<typeof fakeLibrary>, extra: Partial<SecurityCodeRequest> = {}) =>
    library.options.onSecurityCode({ image: PNG, mime: 'image/png', attempt: 1, maxAttempts: 3, ...extra })

  it('shows the portal’s image to the student and passes back exactly what they type', async () => {
    const createOcrClient = vi.fn(() => async () => null)
    const { controller, library, onCodeNeeded } = setup({ createOcrClient })
    await controller.start({ feeProfile: false })
    const answer = ask(library)
    const prompt = codePrompt(controller)
    expect(prompt).toMatchObject({ imageBase64: PNG, mime: 'image/png', attempt: 1, maxAttempts: 3, mode: 'manual' })
    expect(prompt).not.toHaveProperty('reason')
    expect(createOcrClient).not.toHaveBeenCalled()
    expect(onCodeNeeded).toHaveBeenCalledOnce()
    expect(controller.submitSecurityCode('  aB3x ', prompt.requestId)).toEqual({ ok: true })
    await expect(answer).resolves.toBe('aB3x')
    expect(running(controller).securityCode).toBeNull()
  })

  it('does not accept an empty, long or spaced answer, and keeps waiting', async () => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: false })
    const answer = ask(library)
    const { requestId } = codePrompt(controller)
    for (const bad of ['', '   ', 'x'.repeat(13), 'a b', 'a\u0000b', 5, null, undefined]) {
      expect(controller.submitSecurityCode(bad, requestId)).toMatchObject({ ok: false, error: 'invalid_input' })
    }
    expect(running(controller).securityCode).not.toBeNull()
    controller.submitSecurityCode('ok12', requestId)
    await expect(answer).resolves.toBe('ok12')
  })

  it('refuses an answer when no code was asked for', async () => {
    const { controller } = setup()
    expect(controller.submitSecurityCode('abcd', 'ended')).toMatchObject({ ok: false, error: 'not_running' })
    await controller.start({ feeProfile: false })
    expect(controller.submitSecurityCode('abcd', 'ended')).toMatchObject({ ok: false, error: 'not_running' })
  })

  it('asks again with the new image after a wrong code', async () => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: false })
    const first = ask(library)
    const firstId = codePrompt(controller).requestId
    controller.submitSecurityCode('wrong', firstId)
    await first
    const second = ask(library, { attempt: 2, image: 'AAAA' })
    const prompt = codePrompt(controller)
    expect(prompt).toMatchObject({ attempt: 2, imageBase64: 'AAAA', mode: 'manual', reason: 'rejected' })
    expect(prompt.requestId).not.toBe(firstId)
    expect(controller.submitSecurityCode('stale', firstId)).toMatchObject({ ok: false, error: 'not_running' })
    controller.submitSecurityCode('right', prompt.requestId)
    await expect(second).resolves.toBe('right')
  })

  it('uses the injected bundled recognizer, never the external factory', async () => {
    let ready!: (code: string | null) => void
    const recognizeLocal = vi.fn<OcrRecognizer>(() => new Promise((resolve) => { ready = resolve }))
    const t = setupAutomatic({
      settings: { get: async () => ({ diagnostics: false, ocr: { ...AUTOMATIC_OCR, provider: 'bundled', localConsent: 'allowed' } }) },
      recognizeLocal,
    })
    await t.controller.start({ feeProfile: false })
    const answer = ask(t.library)
    expect(codePrompt(t.controller).mode).toBe('automatic')
    expect(recognizeLocal).toHaveBeenCalledOnce()
    expect(t.createOcrClient).not.toHaveBeenCalled()
    ready('ABC12')
    await expect(answer).resolves.toBe('ABC12')
  })

  it.each(['pending', 'denied'] as const)('uses manual entry when local permission is %s', async (localConsent) => {
    const recognizeLocal = vi.fn<OcrRecognizer>(async () => 'ABC12')
    const t = setupAutomatic({
      settings: { get: async () => ({ diagnostics: false, ocr: { ...AUTOMATIC_OCR, provider: 'bundled', localConsent } }) },
      recognizeLocal,
    })
    await t.controller.start({ feeProfile: false })
    const answer = ask(t.library)
    expect(codePrompt(t.controller)).toMatchObject({ mode: 'manual', reason: 'unavailable' })
    expect(recognizeLocal).not.toHaveBeenCalled()
    expect(t.createOcrClient).not.toHaveBeenCalled()
    t.controller.submitSecurityCode('typed', codePrompt(t.controller).requestId)
    await expect(answer).resolves.toBe('typed')
  })

  it('manual takeover aborts bundled readiness and ignores its late response', async () => {
    let finish!: (code: string | null) => void
    const recognizeLocal = vi.fn<OcrRecognizer>(() => new Promise((resolve) => { finish = resolve }))
    const t = setupAutomatic({
      settings: { get: async () => ({ diagnostics: false, ocr: { ...AUTOMATIC_OCR, provider: 'bundled', localConsent: 'allowed' } }) },
      recognizeLocal,
    })
    await t.controller.start({ feeProfile: false })
    const answer = ask(t.library)
    const prompt = codePrompt(t.controller)
    t.controller.useManualSecurityCode(prompt.requestId)
    expect(recognizeLocal.mock.calls[0]![0].signal?.aborted).toBe(true)
    finish('STALE')
    await Promise.resolve()
    expect(codePrompt(t.controller).mode).toBe('manual')
    t.controller.submitSecurityCode('typed', prompt.requestId)
    await expect(answer).resolves.toBe('typed')
  })

  it('cancels bundled readiness with the fetch', async () => {
    const recognizeLocal = vi.fn<OcrRecognizer>(() => new Promise(() => undefined))
    const t = setupAutomatic({
      settings: { get: async () => ({ diagnostics: false, ocr: { ...AUTOMATIC_OCR, provider: 'bundled', localConsent: 'allowed' } }) },
      recognizeLocal,
    })
    await t.controller.start({ feeProfile: false })
    const answer = ask(t.library)
    const rejected = expect(answer).rejects.toMatchObject({ code: 'cancelled' })
    t.controller.cancel()
    await rejected
    expect(recognizeLocal.mock.calls[0]![0].signal?.aborted).toBe(true)
    await t.controller.whenIdle()
  })

  it('passes the recognized code to the library and uses manual entry if the portal rejects it', async () => {
    const t = setupAutomatic()
    await t.controller.start({ feeProfile: false })
    const first = ask(t.library)
    const automatic = codePrompt(t.controller)
    expect(automatic).toMatchObject({ mode: 'automatic', attempt: 1, expiresAt: '2026-03-01T10:03:00.000Z' })
    expect(t.createOcrClient).toHaveBeenCalledExactlyOnceWith({ endpoint: AUTOMATIC_OCR.endpoint })
    expect(t.recognize).toHaveBeenCalledExactlyOnceWith({ image: PNG, mime: 'image/png', signal: expect.any(AbortSignal) })
    expect(t.onCodeNeeded).not.toHaveBeenCalled()
    expect(t.controller.submitSecurityCode('typed', automatic.requestId)).toMatchObject({ ok: false, error: 'invalid_input' })

    t.complete('ABC12')
    await expect(first).resolves.toBe('ABC12')
    expect(running(t.controller).securityCode).toBeNull()

    const second = ask(t.library, { attempt: 2, image: 'AAAA' })
    const manual = codePrompt(t.controller)
    expect(manual).toMatchObject({ mode: 'manual', reason: 'rejected', attempt: 2, imageBase64: 'AAAA' })
    expect(manual.requestId).not.toBe(automatic.requestId)
    expect(t.recognize).toHaveBeenCalledOnce()
    expect(t.onCodeNeeded).toHaveBeenCalledOnce()
    expect(t.controller.submitSecurityCode('new123', manual.requestId)).toEqual({ ok: true })
    await expect(second).resolves.toBe('new123')
  })

  it.each([
    { result: null, reason: 'abstained' },
    { result: new Error('private provider details'), reason: 'unavailable' },
    { result: 'AB', reason: 'unavailable' },
    { result: 'A!BCD', reason: 'unavailable' },
  ])('keeps the same challenge and deadline when OCR is $reason', async ({ result, reason }) => {
    const t = setupAutomatic()
    await t.controller.start({ feeProfile: false })
    const answer = ask(t.library)
    const automatic = codePrompt(t.controller)
    if (result instanceof Error) t.deny(result)
    else t.complete(result)
    await Promise.resolve()

    expect(codePrompt(t.controller)).toEqual({ ...automatic, mode: 'manual', reason })
    expect(t.onCodeNeeded).toHaveBeenCalledOnce()
    expect(t.controller.submitSecurityCode('manual1', automatic.requestId)).toEqual({ ok: true })
    await expect(answer).resolves.toBe('manual1')
  })

  it('aborts OCR on manual takeover and ignores a result that arrives during a later challenge', async () => {
    const t = setupAutomatic()
    await t.controller.start({ feeProfile: false })
    const first = ask(t.library)
    const automatic = codePrompt(t.controller)
    const signal = t.recognize.mock.calls[0]?.[0].signal
    expect(signal?.aborted).toBe(false)
    expect(t.controller.useManualSecurityCode(automatic.requestId)).toEqual({ ok: true })
    expect(signal?.aborted).toBe(true)
    expect(codePrompt(t.controller)).toEqual({ ...automatic, mode: 'manual' })

    expect(t.controller.submitSecurityCode('manual1', automatic.requestId)).toEqual({ ok: true })
    await expect(first).resolves.toBe('manual1')
    const second = ask(t.library, { attempt: 2, image: 'AAAA' })
    const later = codePrompt(t.controller)
    const changes = t.onChange.mock.calls.length
    t.complete('STALE')
    await Promise.resolve()

    expect(t.onChange).toHaveBeenCalledTimes(changes)
    expect(codePrompt(t.controller)).toEqual(later)
    expect(t.controller.useManualSecurityCode(automatic.requestId)).toMatchObject({ ok: false, error: 'not_running' })
    expect(t.controller.submitSecurityCode('manual2', later.requestId)).toEqual({ ok: true })
    await expect(second).resolves.toBe('manual2')
  })

  it('aborts an in-flight OCR request when the fetch is cancelled', async () => {
    const t = setupAutomatic()
    await t.controller.start({ feeProfile: false })
    const answer = ask(t.library)
    const cancelled = expect(answer).rejects.toMatchObject({ code: 'cancelled' })
    const signal = t.recognize.mock.calls[0]?.[0].signal
    t.controller.cancel()
    await cancelled
    await t.controller.whenIdle()
    expect(signal?.aborted).toBe(true)
    t.deny(new Error('provider finished after cancellation'))
    await Promise.resolve()
    expect(last(t.controller).outcome).toBe('cancelled')
    expect(t.onCodeNeeded).not.toHaveBeenCalled()
  })

  it('includes OCR in the challenge deadline and ignores a result that arrives after it', async () => {
    vi.useFakeTimers()
    try {
      const t = setupAutomatic({ codeTimeoutMs: 1000 })
      await t.controller.start({ feeProfile: false })
      const answer = ask(t.library)
      const timedOut = expect(answer).rejects.toBeInstanceOf(SecurityCodeTimeoutError)

      await vi.advanceTimersByTimeAsync(1000)
      await timedOut
      expect(t.recognize.mock.calls[0]?.[0].signal?.aborted).toBe(true)
      t.complete('STALE')
      await Promise.resolve()
      expect(running(t.controller).securityCode).toBeNull()
      expect(t.onCodeNeeded).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up with a plain message when the student does not type it in time', async () => {
    vi.useFakeTimers()
    try {
      const { controller, library } = setup({ codeTimeoutMs: 1000 })
      await controller.start({ feeProfile: false })
      const answer = ask(library)
      const outcome = expect(answer).rejects.toBeInstanceOf(SecurityCodeTimeoutError)
      await vi.advanceTimersByTimeAsync(1001)
      await outcome
      expect(running(controller).securityCode).toBeNull()
      // The library reports the rejected provider as the error's own code.
      library.finish({ errors: [{ stage: 'login', code: 'security_code_timeout', message: 'x' }] })
      await controller.whenIdle()
      expect(last(controller)).toMatchObject({ outcome: 'failed', summary: expect.stringMatching(/No security code was entered/), needs: null })
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports too many wrong codes', async () => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: false })
    library.finish({ errors: [{ stage: 'login', code: 'security_code_too_many_wrong', message: 'x' }] })
    await controller.whenIdle()
    expect(last(controller).summary).toMatch(/not accepted too many times/)
  })

  it('refuses anything that is not a small image, so the window never shows odd content', async () => {
    const { controller, library, createOcrClient } = setupAutomatic()
    await controller.start({ feeProfile: false })
    for (const bad of [{ mime: 'text/html' }, { mime: 'image/svg+xml' }, { image: '' }, { image: '<script>' }, { image: 'A'.repeat(400_001) }]) {
      await expect(ask(library, bad)).rejects.toThrow()
      expect(running(controller).securityCode).toBeNull()
    }
    expect(createOcrClient).not.toHaveBeenCalled()
  })
})

describe('cancelling', () => {
  it('stops while the student is typing the code, saves nothing and says so', async () => {
    const { controller, library, saved } = setup()
    await controller.start({ feeProfile: false })
    const answer = library.options.onSecurityCode({ image: PNG, mime: 'image/png', attempt: 1, maxAttempts: 3 })
    const rejected = expect(answer).rejects.toMatchObject({ code: 'cancelled' })
    expect(controller.cancel()).toEqual({ ok: true })
    expect(library.options.signal?.aborted).toBe(true)
    await rejected
    await controller.whenIdle()
    expect(last(controller)).toMatchObject({ outcome: 'cancelled', summary: 'Cancelled. Nothing was changed.' })
    expect(saved).toEqual({})
    expect(controller.running).toBe(false)
  })

  it('discards data that arrived just before the cancel', async () => {
    const { controller, library, saved } = setup()
    await controller.start({ feeProfile: false })
    controller.cancel()
    library.finish({ academics: sampleAcademics() })
    await controller.whenIdle()
    expect(saved).toEqual({})
  })

  it('has nothing to cancel when idle', () => {
    expect(setup().controller.cancel()).toMatchObject({ ok: false, error: 'not_running' })
  })
})

describe('results', () => {
  it('saves both data sets and reports success', async () => {
    const { controller, library, saved } = setup()
    await controller.start({ feeProfile: false })
    library.options.onStage?.('login')
    library.options.onStage?.('academics')
    library.options.onStage?.('academic_history')
    library.finish({ academics: sampleAcademics(), academic_history: sampleAcademicHistory() })
    await controller.whenIdle()
    expect(saved).toEqual({ academics: sampleAcademics(), academic_history: sampleAcademicHistory() })
    expect(last(controller)).toMatchObject({
      outcome: 'ok',
      issues: [],
      finishedAt: '2026-03-01T10:00:00.000Z',
      steps: [
        { id: 'login', state: 'done' },
        { id: 'academics', state: 'done' },
        { id: 'academic_history', state: 'done' },
      ],
    })
  })

  it('saves the fee profile too when it was asked for, and nothing the app did not ask for', async () => {
    const { controller, library, saved } = setup()
    await controller.start({ feeProfile: true })
    const feeProfile = { email: 'a@example.test', mobile: '0', quota: null, category_claimed: null, category_alloted: null, course_full: null, batch: '2022' }
    library.finish({
      fee_profile: feeProfile,
      academics: sampleAcademics(),
      academic_history: sampleAcademicHistory(),
      // The library may return more than was asked in other apps; this one stores only what it requested.
      ...({ student: { name: 'x' }, photo: { bytes: 1 } } as object),
    })
    await controller.whenIdle()
    expect(Object.keys(saved).sort()).toEqual(['academic_history', 'academics', 'fee_profile'])
  })

  it('wrong details: a plain message, nothing saved, the other stages skipped', async () => {
    const { controller, library, saved } = setup()
    await controller.start({ feeProfile: false })
    library.options.onStage?.('login')
    library.finish({ errors: [{ stage: 'login', code: 'auth_failed', message: 'Login failed: wrong USN/DOB at https://portal.example/x?token=SECRET' }] })
    await controller.whenIdle()
    const result = last(controller)
    expect(result).toMatchObject({ outcome: 'failed', needs: 'details', summary: expect.stringMatching(/did not accept your details/) })
    expect(result.steps.map((s) => s.state)).toEqual(['failed', 'skipped', 'skipped'])
    expect(saved).toEqual({})
    // The library's own words are never shown.
    expect(JSON.stringify(result)).not.toMatch(/SECRET|portal\.example|Login failed/)
  })

  it('a codeless "Login failed" refusal still says the details were not accepted', async () => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: false })
    library.finish({ errors: [{ stage: 'login', code: 'unknown', message: 'Login failed: wrong USN/DOB or portal error.' }] })
    await controller.whenIdle()
    expect(last(controller)).toMatchObject({ outcome: 'failed', needs: 'details', summary: expect.stringMatching(/did not accept your details/) })
  })

  it.each([
    ['portal_unreachable', /could not be reached/, null],
    ['portal_identity_blocked', /turned this browser away/, null],
    ['portal_network_blocked', /does not accept this network/, null],
    ['rate_limited', /too many requests/, null],
    ['chrome_not_installed', /google\.com\/chrome/, 'chrome'],
  ])('login error %s gives a plain message', async (code, pattern, needs) => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: false })
    library.finish({ errors: [{ stage: 'login', code, message: 'raw' }] })
    await controller.whenIdle()
    expect(last(controller)).toMatchObject({ outcome: 'failed', summary: expect.stringMatching(pattern), needs })
  })

  it('keeps what was read when one stage fails, and says what is missing', async () => {
    const { controller, library, saved } = setup()
    await controller.start({ feeProfile: false })
    library.finish({ academics: sampleAcademics(), errors: [{ stage: 'academic_history', code: 'portal_changed', message: 'raw' }] })
    await controller.whenIdle()
    expect(Object.keys(saved)).toEqual(['academics'])
    const result = last(controller)
    expect(result.outcome).toBe('partial')
    expect(result.issues).toEqual([{ step: 'academic_history', message: expect.stringMatching(/looks different/) }])
    expect(result.steps.find((s) => s.id === 'academic_history')?.state).toBe('failed')
    expect(result.steps.find((s) => s.id === 'academics')?.state).not.toBe('failed')
  })

  it('counts courses the library skipped, still saving the rest', async () => {
    const { controller, library, saved } = setup()
    await controller.start({ feeProfile: false })
    library.finish({
      academics: sampleAcademics(),
      academic_history: sampleAcademicHistory(),
      errors: [
        { stage: 'academics', code: 'portal_changed', message: 'XX101: x' },
        { stage: 'academics', code: 'portal_changed', message: 'XX102: x' },
      ],
    })
    await controller.whenIdle()
    expect(Object.keys(saved).sort()).toEqual(['academic_history', 'academics'])
    expect(last(controller)).toMatchObject({ outcome: 'partial', issues: [{ step: 'academics', message: expect.stringMatching(/2 courses could not be read/) }] })
  })

  it('does not overwrite saved academics with a half-read set after a rate limit, and skips the rest', async () => {
    const { controller, library, saved } = setup()
    await controller.start({ feeProfile: false })
    library.finish({ academics: { courses: [] }, errors: [{ stage: 'academics', code: 'rate_limited', message: 'slow down' }] })
    await controller.whenIdle()
    expect(saved).toEqual({})
    const result = last(controller)
    expect(result).toMatchObject({ outcome: 'failed', summary: expect.stringMatching(/too many requests/) })
    expect(result.steps.map((s) => s.state)).toEqual(['skipped', 'failed', 'skipped'])
  })

  it('flags a stage that came back empty without saying why', async () => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: false })
    library.finish({ academics: sampleAcademics() })
    await controller.whenIdle()
    expect(last(controller)).toMatchObject({ outcome: 'partial', issues: [{ step: 'academic_history', message: expect.stringMatching(/nothing back/) }] })
  })

  it('a bad option (the library throws a TypeError) tells the student to re-enter their details', async () => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: false })
    library.throwError(new TypeError('credentials.usn must be a USN such as 1MS00XX000'))
    await controller.whenIdle()
    expect(last(controller)).toMatchObject({ outcome: 'failed', needs: 'details', summary: expect.stringMatching(/not in the form the portal needs/) })
  })

  it('an unexpected crash is a general message, and the app can fetch again', async () => {
    const { controller, library } = setup()
    await controller.start({ feeProfile: false })
    library.throwError(new Error('Target closed at /Users/someone/secret'))
    await controller.whenIdle()
    const result = last(controller)
    expect(result.summary).toMatch(/Something went wrong/)
    expect(JSON.stringify(result)).not.toContain('secret')
    expect(await controller.start({ feeProfile: false })).toEqual({ ok: true })
  })

  it('a failed save is reported, not thrown', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { controller, library } = setup({
      store: {
        save: async () => {
          throw new Error('disk full')
        },
      },
    })
    await controller.start({ feeProfile: false })
    library.finish({ academics: sampleAcademics(), academic_history: sampleAcademicHistory() })
    await controller.whenIdle()
    expect(last(controller)).toMatchObject({ outcome: 'failed', summary: expect.stringMatching(/Something went wrong/) })
    expect(controller.running).toBe(false)
    error.mockRestore()
  })
})

describe('diagnostics detail', () => {
  it('shows the library’s code and message only when diagnostics are on', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const off = setup()
    await off.controller.start({ feeProfile: false })
    off.library.finish({ errors: [{ stage: 'login', code: 'unknown', message: 'locator.click: Target closed' }] })
    await off.controller.whenIdle()
    expect(JSON.stringify(last(off.controller))).not.toContain('Target closed')

    const on = setup({ settings: { get: async () => ({ diagnostics: true, ocr: MANUAL_OCR }) } })
    await on.controller.start({ feeProfile: false })
    on.library.finish({ errors: [{ stage: 'login', code: 'unknown', message: 'locator.click: Target closed' }] })
    await on.controller.whenIdle()
    expect(last(on.controller).issues[0]).toMatchObject({ detail: 'unknown: locator.click: Target closed' })
    vi.restoreAllMocks()
  })
})

describe('what is never logged', () => {
  it('keeps login data and OCR errors out of console calls', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined))
    const { controller, library, deny } = setupAutomatic()
    await controller.start({ feeProfile: false })
    const answer = library.options.onSecurityCode({ image: PNG, mime: 'image/png', attempt: 1, maxAttempts: 3 })
    const providerDetail = 'synthetic provider error with private detail'
    deny(new Error(providerDetail))
    await Promise.resolve()
    expect(codePrompt(controller)).toMatchObject({ mode: 'manual', reason: 'unavailable' })
    controller.submitSecurityCode('TYPED7', codePrompt(controller).requestId)
    await answer
    library.throwError(new Error(`boom ${CREDS.usn} ${CREDS.secondFactor.value} TYPED7`))
    await controller.whenIdle()
    const printed = spies.flatMap((spy) => spy.mock.calls.flat().map(String)).join('\n')
    for (const secret of [CREDS.usn, CREDS.secondFactor.value, 'TYPED7', '2001', PNG, providerDetail, AUTOMATIC_OCR.endpoint]) {
      expect(printed).not.toContain(secret)
    }
    vi.restoreAllMocks()
  })
})
