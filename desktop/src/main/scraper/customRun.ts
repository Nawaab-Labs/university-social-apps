import { randomUUID } from 'node:crypto'
import { runScraper, type CodeRequest, type FailureReason, type RunOutcome, type ScraperManifest, type ScrapeResultDocument } from '@university-social/scraper-host'
import type { ActionResult, ScrapeIssue, ScrapeOutcome, ScrapeStatus, SecurityCodePrompt, StepProgress } from '../../shared/ipc'
import { SECURITY_CODE_TIMEOUT_MS } from '../scrapeController'

/**
 * One run of a scraper that is not the bundled MSRIT one: an installed college
 * scraper or an attached folder, started through `runScraper` with its
 * environment allowlist (SW-03).
 *
 * This file has no way to reach the security-code reader, on purpose: it takes
 * no OCR dependency, and a person types every code.
 */

export interface CustomRunDeps {
  /** The program that runs a scraper's `node` command: this app, in Node mode. */
  nodePath: string
  /** Saves the data sets of a finished run. */
  save(datasets: Record<string, unknown>): Promise<void>
  onChange(): void
  onCodeNeeded?(): void
  run?: typeof runScraper
  codeTimeoutMs?: number
  now?: () => Date
}

export interface CustomRunRequest {
  /** The folder to run, already checked by the caller. */
  dir: string
  manifest: ScraperManifest
  credentials: Record<string, string>
}

type Failure = Extract<ActionResult, { ok: false }>
const fail = (error: Failure['error'], message: string): Failure => ({ ok: false, error, message })

const FAILURES: Record<FailureReason, string> = {
  cancelled: 'Cancelled. Nothing was changed.',
  timeout: 'The scraper took too long and was stopped.',
  crashed: 'The scraper stopped before it finished.',
  spawn_failed: 'The scraper could not be started.',
  malformed_message: 'The scraper sent something the app could not read, and was stopped.',
  limit_exceeded: 'The scraper sent too much data and was stopped.',
  protocol_error: 'The scraper did not follow the expected steps and was stopped.',
  code_unanswered: 'No security code was entered in time. Start again when you are ready to type it.',
}

/** A scraper's own error text is never shown: only these words, chosen by its code. */
const ERRORS: Record<string, string> = {
  auth_failed: 'The portal did not accept your details. Check them and try again.',
  portal_unreachable: 'The portal could not be reached. Check your internet connection, or try again later.',
  rate_limited: 'The portal says it is getting too many requests. Wait a while before trying again.',
  portal_changed: 'The portal looks different from what the scraper expects. It may need an update.',
  invalid_details: 'Your saved details are not in the form the scraper needs. Remove them and enter them again.',
  invalid_data: 'Some data was not in the expected form and was left out.',
}

interface PendingCode {
  prompt: SecurityCodePrompt
  resolve(code: string): void
  reject(): void
}

export class CustomRun {
  private status: ScrapeStatus = { phase: 'idle', last: null }
  private abort: AbortController | null = null
  private pending: PendingCode | null = null
  private finished: Promise<void> = Promise.resolve()

  constructor(private readonly deps: CustomRunDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }

  get state(): ScrapeStatus {
    return structuredClone(this.status)
  }

  get running(): boolean {
    return this.abort !== null
  }

  whenIdle(): Promise<void> {
    return this.finished
  }

  /** Forget the last result, when another scraper is chosen. */
  reset(): void {
    if (!this.running) this.status = { phase: 'idle', last: null }
  }

  start(request: CustomRunRequest): ActionResult {
    if (this.abort) return fail('scrape_running', 'A fetch is already running.')
    const abort = new AbortController()
    this.abort = abort
    const names = ['login', ...request.manifest.stages.filter((stage) => stage !== 'login')]
    this.status = { phase: 'running', steps: names.map((id) => ({ id, state: 'pending' })), securityCode: null, cancelling: false }
    this.deps.onChange()
    this.finished = this.execute(request, abort)
    return { ok: true }
  }

  cancel(): ActionResult {
    if (!this.abort || this.status.phase !== 'running') return fail('not_running', 'Nothing is being fetched.')
    this.status = { ...this.status, cancelling: true, securityCode: null }
    this.abort.abort()
    this.deps.onChange()
    return { ok: true }
  }

  useManualSecurityCode(): ActionResult {
    return this.pending ? { ok: true } : fail('not_running', 'This security code request has ended.')
  }

  submitSecurityCode(input: unknown, requestId: unknown): ActionResult {
    if (!this.pending || this.pending.prompt.requestId !== requestId) return fail('not_running', 'This security code request has ended.')
    const code = typeof input === 'string' ? input.trim() : ''
    if (code.length === 0 || code.length > 12 || /[\p{C}\s]/u.test(code)) return fail('invalid_input', 'Type the characters shown in the picture.')
    this.pending.resolve(code)
    return { ok: true }
  }

  private async execute(request: CustomRunRequest, abort: AbortController): Promise<void> {
    let last
    try {
      const outcome = await (this.deps.run ?? runScraper)({
        manifestDir: request.dir,
        credentials: request.credentials,
        headless: false,
        signal: abort.signal,
        executables: { node: this.deps.nodePath },
        // Python would otherwise write caches into an attached folder, which would count as a change.
        env: { ELECTRON_RUN_AS_NODE: '1', PYTHONDONTWRITEBYTECODE: '1' },
        codeTimeoutMs: this.deps.codeTimeoutMs ?? SECURITY_CODE_TIMEOUT_MS,
        onStage: (stage) => this.markStage(stage),
        onProgress: ({ stage, done, total }) => this.markProgress(stage, done, total),
        onCodeRequest: (code, signal) => this.askForCode(code, signal),
      })
      last = abort.signal.aborted ? this.result('cancelled', FAILURES.cancelled, [], this.ended(new Set(), false)) : await this.finish(outcome)
    } catch (error) {
      console.error('a scraper run failed:', error instanceof Error ? error.name : 'unknown')
      last = this.result('failed', 'The scraper could not be run.', [], this.ended(new Set(), false))
    }
    this.pending?.reject()
    this.status = { phase: 'idle', last }
    this.abort = null
    this.deps.onChange()
  }

  private async finish(outcome: RunOutcome) {
    if (outcome.status === 'failed') {
      const message = FAILURES[outcome.reason]
      return this.result('failed', message, [{ step: null, message }], this.ended(new Set(['login'])))
    }
    const { schema_version: _version, errors, ...sets } = outcome.result satisfies ScrapeResultDocument
    const datasets = Object.fromEntries(
      Object.entries(sets).filter(
        // A rate-limited part is only partly read: keep the last full copy.
        ([name, value]) => typeof value === 'object' && value !== null && !errors.some((e) => e.stage === name && e.code === 'rate_limited'),
      ),
    )
    const saved = Object.keys(datasets).length
    if (saved > 0) await this.deps.save(datasets)

    const failed = new Set<string>()
    const issues: ScrapeIssue[] = []
    for (const entry of errors) {
      const message = (Object.hasOwn(ERRORS, entry.code) ? ERRORS[entry.code] : undefined) ?? `The scraper reported a problem (${entry.code}).`
      failed.add(entry.stage)
      if (!issues.some((issue) => issue.step === entry.stage && issue.message === message)) issues.push({ step: entry.stage, message })
    }
    const steps = this.ended(failed)
    if (saved === 0) return this.result('failed', issues[0]?.message ?? 'The scraper gave nothing back.', issues, steps)
    if (issues.length > 0) return this.result('partial', 'Some of your records were saved. The rest could not be read.', issues, steps)
    return this.result('ok', 'Your records are saved on this computer.', [], steps)
  }

  private result(outcome: ScrapeOutcome, summary: string, issues: ScrapeIssue[], steps: StepProgress[]) {
    return { outcome, finishedAt: this.now().toISOString(), summary, issues, needs: null, steps }
  }

  private ended(failed: Set<string>, keepDone = true): StepProgress[] {
    const steps = this.status.phase === 'running' ? this.status.steps : []
    return steps.map((step) => {
      if (failed.has(step.id)) return { ...step, state: 'failed' }
      return { ...step, state: keepDone && (step.state === 'running' || step.state === 'done') ? 'done' : 'skipped' }
    })
  }

  private markStage(stage: string): void {
    if (this.status.phase !== 'running') return
    const next = this.status.steps.find((step) => step.id === stage)
    if (!next) return
    for (const step of this.status.steps) if (step.state === 'running') step.state = 'done'
    next.state = 'running'
    this.deps.onChange()
  }

  private markProgress(stage: string, done: number, total: number): void {
    if (this.status.phase !== 'running') return
    const step = this.status.steps.find((candidate) => candidate.id === stage)
    if (!step) return
    step.done = done
    step.total = total
    this.deps.onChange()
  }

  private askForCode(request: CodeRequest, signal: AbortSignal): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (signal.aborted || this.status.phase !== 'running') return reject(new Error('Cancelled.'))
      const prompt: SecurityCodePrompt = {
        requestId: randomUUID(),
        mode: 'manual',
        imageBase64: request.image,
        mime: request.mime,
        attempt: request.attempt,
        maxAttempts: request.maxAttempts,
        expiresAt: new Date(this.now().getTime() + (this.deps.codeTimeoutMs ?? SECURITY_CODE_TIMEOUT_MS)).toISOString(),
      }
      const settle = (finish: () => void): void => {
        if (this.pending !== pending) return
        this.pending = null
        signal.removeEventListener('abort', onAbort)
        if (this.status.phase === 'running') this.status = { ...this.status, securityCode: null }
        finish()
        this.deps.onChange()
      }
      const pending: PendingCode = {
        prompt,
        resolve: (code) => settle(() => resolve(code)),
        reject: () => settle(() => reject(new Error('Cancelled.'))),
      }
      const onAbort = (): void => pending.reject()
      signal.addEventListener('abort', onAbort, { once: true })
      this.pending = pending
      this.status = { ...this.status, securityCode: prompt }
      this.deps.onChange()
      this.deps.onCodeNeeded?.()
    })
  }
}
