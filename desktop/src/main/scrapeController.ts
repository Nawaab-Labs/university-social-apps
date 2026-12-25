import { randomUUID } from 'node:crypto'
import type { DatasetMap, DatasetName } from '../shared/datasets'
import type {
  ActionResult,
  AppSettings,
  OcrSettings,
  ScrapeIssue,
  ScrapeNeeds,
  ScrapeOutcome,
  ScrapeRequest,
  ScrapeStageId,
  ScrapeStatus,
  SecurityCodePrompt,
  StepId,
  StepProgress,
} from '../shared/ipc'
import type { PortalCredentials } from './credentials'
import { codeOf, codeOfEntry, describeErrorCode, ScrapeCancelledError, SecurityCodeTimeoutError } from './scraper/errors'
import type { OcrClientFactory, OcrRecognizer, ScrapeFunction, ScrapeResult, SecurityCodeProvider, StageName } from './scraper/types'

/**
 * One fetch of the student's own records (DS-08, DESK-08).
 *
 * The rules of the app live here, not in the library:
 *  - it starts only when the student clicks, with the app window showing;
 *  - the Chrome window is always visible (`headless: false`);
 *  - automatic recognition sends only the code image to the configured provider;
 *    the student can enter the code directly;
 *  - one login serves every wanted stage, and one run at a time.
 *
 * Nothing in here logs a credential, a code or a library message.
 */

/** Total time allowed for recognition and manual entry for one challenge. */
export const SECURITY_CODE_TIMEOUT_MS = 3 * 60 * 1000

const MAX_CODE_LENGTH = 12
const MAX_IMAGE_BASE64_LENGTH = 400_000
const ALLOWED_MIME = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const

export interface ScrapeControllerDeps {
  scrape: ScrapeFunction
  createOcrClient: OcrClientFactory
  /** Waits for the permission-controlled bundled runtime before making a local request. */
  recognizeLocal?: OcrRecognizer
  vault: { load(): Promise<PortalCredentials | null> }
  store: { save<K extends DatasetName>(dataset: K, value: DatasetMap[K]): Promise<void> }
  settings: { get(): Promise<Pick<AppSettings, 'diagnostics' | 'ocr'>> }
  cipher: { isAvailable(): Promise<boolean>; keychain?: { status(): Promise<string> } }
  findChrome(): Promise<string | null>
  /** True while the app window is showing: the student is at the computer and looking at it. */
  isWindowVisible(): boolean
  /** Where library snapshots go, only when diagnostics are on. */
  diagnosticsDir: string
  /** The state changed; tell the window. */
  onChange(): void
  /** Manual entry is needed: bring the window forward. */
  onCodeNeeded?(): void
  now?: () => Date
  codeTimeoutMs?: number
}

type Failure = Extract<ActionResult, { ok: false }>

function fail(error: Failure['error'], message: string): Failure {
  return { ok: false, error, message }
}

function stagesFor(request: ScrapeRequest): ScrapeStageId[] {
  // The library's own order: fee profile, then academics, then academic history.
  return request.feeProfile === true ? ['fee_profile', 'academics', 'academic_history'] : ['academics', 'academic_history']
}

interface PendingCode {
  prompt: SecurityCodePrompt
  useManual(reason?: SecurityCodePrompt['reason']): void
  resolve(code: string): void
  reject(error: Error): void
}

function cleanCode(input: unknown): string | null {
  const code = typeof input === 'string' ? input.trim() : ''
  return code.length > 0 && code.length <= MAX_CODE_LENGTH && !/[\p{C}\s]/u.test(code) ? code : null
}

export class ScrapeController {
  private status: ScrapeStatus = { phase: 'idle', last: null }
  /** Claimed synchronously by `start`, so two clicks cannot start two runs. */
  private busy = false
  private abort: AbortController | null = null
  private pendingCode: PendingCode | null = null
  private finished: Promise<void> = Promise.resolve()
  private readonly now: () => Date
  private readonly codeTimeoutMs: number

  constructor(private readonly deps: ScrapeControllerDeps) {
    this.now = deps.now ?? (() => new Date())
    this.codeTimeoutMs = deps.codeTimeoutMs ?? SECURITY_CODE_TIMEOUT_MS
  }

  get state(): ScrapeStatus {
    return structuredClone(this.status)
  }

  get running(): boolean {
    return this.busy
  }

  /** Resolves when no run is in progress (used when quitting). */
  whenIdle(): Promise<void> {
    return this.finished
  }

  async start(request: ScrapeRequest): Promise<ActionResult> {
    if (this.busy) return fail('scrape_running', 'A fetch is already running.')
    this.busy = true
    try {
      // The student must be at the app: no background fetches, ever.
      if (!this.deps.isWindowVisible()) return this.release(fail('not_present', 'Open the app window to fetch your records.'))
      if (!(await this.deps.cipher.isAvailable())) {
        return this.release(fail('secure_storage_unavailable', 'This computer has no keychain to keep your records safely.'))
      }
      if (!(await this.deps.findChrome())) {
        return this.release(fail('chrome_not_installed', describeErrorCode('chrome_not_installed').message))
      }
      const credentials = await this.deps.vault.load()
      if (!credentials) return this.release(fail('no_credentials', 'Save your portal details first.'))
      const settings = await this.deps.settings.get()
      const { ocr } = settings
      // Snapshots are page copies on disk, in plain text, and can show the typed details. While the keychain
      // is refused the app promises that nothing secret is written, so the setting is ignored (DESK-20).
      const diagnostics = settings.diagnostics && (await this.deps.cipher.keychain?.status()) !== 'refused'

      const wanted = stagesFor(request)
      const abort = new AbortController()
      this.abort = abort
      const steps: StepProgress[] = [{ id: 'login', state: 'pending' }, ...wanted.map((id) => ({ id, state: 'pending' as const }))]
      this.status = { phase: 'running', steps, securityCode: null, cancelling: false }
      this.deps.onChange()
      this.finished = this.execute({ credentials, wanted, abort, diagnostics, ocr })
      return { ok: true }
    } catch (error) {
      console.error('could not start a fetch:', error instanceof Error ? error.name : 'unknown')
      return this.release(fail('failed', 'The fetch could not be started.'))
    }
  }

  /** Stop the run: closes Chrome, and nothing is saved. */
  cancel(): ActionResult {
    if (!this.busy || !this.abort || this.status.phase !== 'running') return fail('not_running', 'Nothing is being fetched.')
    const hadPrompt = this.pendingCode !== null
    this.status = { ...this.status, cancelling: true, securityCode: null }
    this.abort.abort()
    if (!hadPrompt) this.deps.onChange()
    return { ok: true }
  }

  useManualSecurityCode(requestId: unknown): ActionResult {
    const pending = this.matchCodeRequest(requestId)
    if ('ok' in pending) return pending
    pending.useManual()
    return { ok: true }
  }

  /** The student's answer to the code prompt. It goes to the library as it is typed, trimmed. */
  submitSecurityCode(input: unknown, requestId: unknown): ActionResult {
    const pending = this.matchCodeRequest(requestId)
    if ('ok' in pending) return pending
    if (pending.prompt.mode !== 'manual') return fail('invalid_input', 'Switch to manual entry to type the code.')
    const code = cleanCode(input)
    if (code === null) return fail('invalid_input', 'Type the characters shown in the picture.')
    pending.resolve(code)
    return { ok: true }
  }

  private matchCodeRequest(requestId: unknown): PendingCode | Failure {
    if (typeof requestId !== 'string' || requestId.length === 0) return fail('invalid_input', 'A security code request is required.')
    if (this.pendingCode?.prompt.requestId !== requestId) return fail('not_running', 'This security code request has ended.')
    return this.pendingCode
  }

  private release<T>(result: T): T {
    this.busy = false
    this.abort = null
    return result
  }

  // ----- the run -----------------------------------------------------------

  private async execute(run: {
    credentials: PortalCredentials
    wanted: ScrapeStageId[]
    abort: AbortController
    diagnostics: boolean
    ocr: OcrSettings
  }): Promise<void> {
    const { abort, wanted } = run
    let result: ScrapeResult | null = null
    let thrown: unknown = null
    try {
      result = await this.deps.scrape({
        credentials: run.credentials,
        stages: wanted as StageName[],
        headless: false,
        signal: abort.signal,
        onSecurityCode: this.codeProvider(abort.signal, run.ocr),
        onStage: (stage) => this.markStage(stage),
        onProgress: ({ stage, done, total }) => this.markProgress(stage, done, total),
        ...(run.diagnostics
          ? {
              diagnosticsDir: this.deps.diagnosticsDir,
              log: (level: string, message: string) => {
                if (level === 'WARN' || level === 'ERROR') console.error(`[scraper] ${level} ${message}`)
              },
            }
          : {}),
      })
    } catch (error) {
      thrown = error
    }

    this.pendingCode?.reject(new ScrapeCancelledError())
    let last
    try {
      last = abort.signal.aborted ? this.cancelledResult() : await this.finish(wanted, result, thrown, run.diagnostics)
    } catch (error) {
      console.error('finishing a fetch failed:', error instanceof Error ? error.name : 'unknown')
      last = this.resultOf('failed', describeErrorCode('unknown').message, [], null, [])
    }
    this.status = { phase: 'idle', last }
    this.busy = false
    this.abort = null
    this.deps.onChange()
  }

  private currentSteps(): StepProgress[] {
    return this.status.phase === 'running' ? this.status.steps : []
  }

  private update(change: (steps: StepProgress[]) => void): void {
    if (this.status.phase !== 'running') return
    change(this.status.steps)
    this.deps.onChange()
  }

  private markStage(stage: string): void {
    this.update((steps) => {
      const next = steps.find((step) => step.id === stage)
      if (!next) return
      // A new stage starting means the one before it came back without throwing.
      for (const step of steps) if (step.state === 'running') step.state = 'done'
      next.state = 'running'
    })
  }

  private markProgress(stage: string, done: number, total: number): void {
    if (!Number.isFinite(done) || !Number.isFinite(total)) return
    this.update((steps) => {
      const step = steps.find((candidate) => candidate.id === stage)
      if (step) {
        step.done = done
        step.total = total
      }
    })
  }

  private codeProvider(runSignal: AbortSignal, ocr: OcrSettings): SecurityCodeProvider {
    return (request) =>
      new Promise<string>((resolve, reject) => {
        const signal = request.signal && request.signal !== runSignal ? AbortSignal.any([runSignal, request.signal]) : runSignal
        if (signal.aborted || this.abort?.signal !== runSignal) return reject(new ScrapeCancelledError())
        if (this.pendingCode) return reject(new Error('A security code request is already pending.'))
        const image = typeof request.image === 'string' ? request.image : ''
        const mime = ALLOWED_MIME.find((value) => value === request.mime)
        if (!mime || image.length === 0 || image.length > MAX_IMAGE_BASE64_LENGTH || !/^[A-Za-z0-9+/=]+$/.test(image)) {
          // Not an image we can safely show. The student cannot be asked, so the login ends.
          return reject(new Error('The code image was not usable.'))
        }
        const recognition = new AbortController()
        const retry = request.attempt > 1
        const prompt: SecurityCodePrompt = {
          requestId: randomUUID(),
          mode: retry ? 'manual' : ocr.mode,
          ...(retry ? { reason: 'rejected' } : {}),
          imageBase64: image,
          mime,
          attempt: request.attempt,
          maxAttempts: request.maxAttempts,
          expiresAt: new Date(this.now().getTime() + this.codeTimeoutMs).toISOString(),
        }
        const settle = (finish: () => void): void => {
          if (this.pendingCode !== pending) return
          this.pendingCode = null
          clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
          if (this.status.phase === 'running') this.status = { ...this.status, securityCode: null }
          recognition.abort()
          finish()
          this.deps.onChange()
        }
        const pending: PendingCode = {
          prompt,
          useManual: (reason) => {
            if (this.pendingCode !== pending || pending.prompt.mode === 'manual') return
            pending.prompt = { ...prompt, mode: 'manual', ...(reason ? { reason } : {}) }
            recognition.abort()
            this.showCodePrompt(pending)
          },
          resolve: (code) => settle(() => resolve(code)),
          reject: (error) => settle(() => reject(error)),
        }
        const onAbort = (): void => pending.reject(new ScrapeCancelledError())
        const timer = setTimeout(() => pending.reject(new SecurityCodeTimeoutError()), this.codeTimeoutMs)
        signal.addEventListener('abort', onAbort, { once: true })
        this.pendingCode = pending
        this.showCodePrompt(pending)
        if (prompt.mode === 'automatic' && !recognition.signal.aborted) {
          void this.recognizeCode(pending, ocr, recognition.signal)
        }
      })
  }

  private showCodePrompt(pending: PendingCode): void {
    if (this.pendingCode !== pending || this.status.phase !== 'running') return
    this.status = { ...this.status, securityCode: pending.prompt }
    this.deps.onChange()
    if (pending.prompt.mode === 'manual') this.deps.onCodeNeeded?.()
  }

  private async recognizeCode(pending: PendingCode, ocr: OcrSettings, signal: AbortSignal): Promise<void> {
    let answer: string | null
    try {
      const recognize = ocr.provider === 'bundled'
        ? ocr.localConsent === 'allowed' ? this.deps.recognizeLocal : undefined
        : this.deps.createOcrClient({ endpoint: ocr.endpoint })
      if (!recognize) throw new Error('On-device OCR is unavailable')
      const { imageBase64: image, mime } = pending.prompt
      answer = await recognize({ image, mime, signal })
    } catch {
      pending.useManual('unavailable')
      return
    }
    if (signal.aborted) return
    if (typeof answer === 'string' && /^[A-Z0-9]{5}$/.test(answer)) pending.resolve(answer)
    else pending.useManual(answer === null ? 'abstained' : 'unavailable')
  }

  // ----- the outcome -------------------------------------------------------

  private cancelledResult() {
    return this.resultOf('cancelled', describeErrorCode('cancelled').message, [], null, this.markEnded([], false))
  }

  private resultOf(outcome: ScrapeOutcome, summary: string, issues: ScrapeIssue[], needs: ScrapeNeeds, steps: StepProgress[]) {
    return { outcome, finishedAt: this.now().toISOString(), summary, issues, needs, steps }
  }

  /** Final step states: a started step is done unless it failed; one never reached is skipped. */
  private markEnded(failed: StepId[], keepDone = true): StepProgress[] {
    return this.currentSteps().map((step) => {
      if ((failed as string[]).includes(step.id)) return { ...step, state: 'failed' as const }
      if (step.state === 'running' || step.state === 'done') return { ...step, state: keepDone ? ('done' as const) : ('skipped' as const) }
      return { ...step, state: 'skipped' as const }
    })
  }

  private async finish(wanted: ScrapeStageId[], result: ScrapeResult | null, thrown: unknown, diagnostics: boolean) {
    if (thrown !== null || !result) {
      const code = thrown instanceof TypeError ? 'invalid_details' : codeOf(thrown)
      const info = describeErrorCode(code)
      const detail = diagnostics ? { detail: `${code}${thrown instanceof Error ? `: ${thrown.name}` : ''}` } : {}
      return this.resultOf('failed', info.message, [{ step: null, message: info.message, ...detail }], info.needs, this.markEnded(['login']))
    }

    const errors = Array.isArray(result.errors) ? result.errors : []
    const issues: ScrapeIssue[] = []
    const failedSteps = new Set<StepId>()
    let needs: ScrapeNeeds = null
    const seen = new Set<string>()
    const addIssue = (step: StepId | null, message: string, detail?: string): void => {
      const key = `${step}|${message}`
      if (seen.has(key)) return
      seen.add(key)
      // With diagnostics on, the student (or whoever helps them) sees what the library said; otherwise only our words.
      issues.push({ step, message, ...(diagnostics && detail ? { detail } : {}) })
    }

    // Save what came back. A stage that hit a rate limit returns only part of its data: keep the last full copy instead.
    const rateLimited = (stage: string): boolean => errors.some((entry) => entry.stage === stage && entry.code === 'rate_limited')
    const saved: DatasetName[] = []
    for (const stage of wanted) {
      const value = result[stage]
      const usable = typeof value === 'object' && value !== null && !rateLimited(stage)
      if (!usable) continue
      await this.deps.store.save(stage, value as never)
      saved.push(stage)
    }

    const courseErrors = errors.filter((entry) => entry.stage === 'academics' && result.academics !== undefined && entry.code !== 'rate_limited')
    for (const entry of errors) {
      const info = describeErrorCode(codeOfEntry(entry))
      const step = (['login', ...wanted] as string[]).includes(entry.stage) ? (entry.stage as StepId) : null
      if (info.needs && !needs) needs = info.needs
      if (courseErrors.includes(entry)) continue
      if (step) failedSteps.add(step)
      addIssue(step, info.message, `${entry.code}: ${String(entry.message).slice(0, 200)}`)
    }
    if (courseErrors.length > 0) {
      const count = courseErrors.length
      addIssue('academics', `${count} course${count === 1 ? '' : 's'} could not be read and ${count === 1 ? 'is' : 'are'} missing from your attendance and marks.`)
    }
    // A stage that neither returned data nor said why. After a rate limit or an unreachable portal the library
    // stops on purpose, so the stages it never reached are skipped, not failed.
    const stopped = errors.some((entry) => entry.code === 'rate_limited' || entry.code === 'portal_unreachable')
    for (const stage of wanted) {
      if (!stopped && result[stage] === undefined && !errors.some((entry) => entry.stage === stage || entry.stage === 'login')) {
        failedSteps.add(stage)
        addIssue(stage, 'The portal gave nothing back for this part.')
      }
    }

    const steps = this.markEnded([...failedSteps])
    if (issues.length === 0) {
      return this.resultOf('ok', 'Your records are saved on this computer.', [], null, steps)
    }
    if (saved.length > 0) {
      return this.resultOf('partial', 'Some of your records were saved. The rest could not be read.', issues, needs, steps)
    }
    return this.resultOf('failed', issues[0]?.message ?? describeErrorCode('unknown').message, issues, needs, steps)
  }
}
