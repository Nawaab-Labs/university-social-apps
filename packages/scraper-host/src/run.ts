import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { loadManifest, type ScraperManifest, type UploadSet } from './manifest.js'
import { LimitExceededError, LineDecoder, type LineLimits } from './protocol/codec.js'
import {
  encodeMessage,
  MalformedMessageError,
  MAX_CODE_CHARS,
  parseScraperMessage,
  PROTOCOL_VERSION,
  type CodeImageType,
  type HostMessage,
  type ScrapeResultDocument,
  type ScraperMessage,
} from './protocol/messages.js'
import { ProcessTree } from './tree.js'
import { validateResult } from './validate.js'

export const DEFAULT_RUN_TIMEOUT_MS = 15 * 60 * 1000
export const DEFAULT_CODE_TIMEOUT_MS = 3 * 60 * 1000
export const DEFAULT_GRACE_MS = 5000
/** How long stdout may still deliver after the scraper exits, when something else holds the pipe open. */
const DRAIN_MS = 500

/** The only variables a scraper inherits: enough to find programs, a home, a temporary folder and a display. */
export const ENVIRONMENT_ALLOWLIST = [
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ProgramFiles',
  'ProgramFiles(x86)', 'ProgramW6432', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR',
] as const

export interface CodeRequest {
  /** Base64 of the portal's security code image. */
  image: string
  mime: CodeImageType
  attempt: number
  maxAttempts: number
}

export interface RunOptions extends LineLimits {
  manifestDir: string
  /** One string for each `credentials` entry of the manifest. Sent over stdin only. */
  credentials: Record<string, string>
  /** Defaults to every stage in the manifest. */
  stages?: string[]
  headless?: boolean
  onStage?: (stage: string) => void
  onProgress?: (progress: { stage: string; done: number; total: number }) => void
  /**
   * Ask a person for the code. `signal` aborts when the answer is no longer
   * wanted. Rejecting, or not answering in time, ends the run.
   */
  onCodeRequest?: (request: CodeRequest, signal: AbortSignal) => Promise<string>
  /** The scraper's stderr, which is otherwise discarded. It may hold personal data: do not log or store it by default. */
  onDiagnostics?: (chunk: Buffer) => void
  signal?: AbortSignal
  timeoutMs?: number
  codeTimeoutMs?: number
  /** How long the scraper gets to stop after being asked, and again after SIGTERM. */
  graceMs?: number
  /** Programs to use instead of a name in `command`, for example `{ node: process.execPath }`. */
  executables?: Record<string, string>
  /** Added to the allowlisted environment. Never put credentials here. */
  env?: Record<string, string>
}

export type FailureReason =
  | 'cancelled'
  | 'timeout'
  | 'crashed'
  | 'spawn_failed'
  | 'malformed_message'
  | 'limit_exceeded'
  | 'protocol_error'
  | 'code_unanswered'

export type RunOutcome =
  | {
      status: 'completed'
      result: ScrapeResultDocument
      /** The data sets in `result` that the manifest marks as uploads and that passed their schema. */
      uploads: UploadSet[]
    }
  | { status: 'failed'; reason: FailureReason; exitCode?: number | null }

function environment(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const name of ENVIRONMENT_ALLOWLIST) {
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  return { ...env, ...extra }
}

/** Mistakes by the caller throw. Messages name keys and stages, never values. */
function startMessage(manifest: ScraperManifest, options: RunOptions): HostMessage {
  const stages = options.stages ?? manifest.stages
  const unknown = stages.find((stage) => !manifest.stages.includes(stage))
  if (unknown !== undefined) throw new TypeError(`The scraper has no stage "${unknown}".`)
  if (stages.length === 0) throw new TypeError('At least one stage is needed.')
  const credentials: Record<string, string> = {}
  for (const { key } of manifest.credentials) {
    const value = Object.hasOwn(options.credentials, key) ? options.credentials[key] : undefined
    if (typeof value !== 'string') throw new TypeError(`The credential "${key}" is missing.`)
    credentials[key] = value
  }
  return { type: 'start', protocol: PROTOCOL_VERSION, credentials, stages, headless: options.headless ?? false }
}

/**
 * Run one scraper once. Resolves when the run has an outcome and the scraper
 * and what it started have been stopped. Rejects only for a bad manifest or
 * bad options. Nothing is logged here.
 */
export async function runScraper(options: RunOptions): Promise<RunOutcome> {
  const manifest = await loadManifest(options.manifestDir)
  const start = startMessage(manifest, options)
  if (options.signal?.aborted) return { status: 'failed', reason: 'cancelled' }

  const folder = path.resolve(options.manifestDir)
  const [name = '', ...args] = manifest.command
  const override = options.executables && Object.hasOwn(options.executables, name) ? options.executables[name] : undefined
  const program = override ?? (/[\\/]/.test(name) ? path.resolve(folder, name) : name)

  let child: ChildProcess
  try {
    child = spawn(program, args, {
      cwd: folder,
      env: environment(options.env),
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      // A process group of its own, so the whole group can be stopped.
      detached: process.platform !== 'win32',
      windowsHide: true,
    })
  } catch {
    return { status: 'failed', reason: 'spawn_failed' }
  }
  return supervise(child, manifest, start, options)
}

function supervise(child: ChildProcess, manifest: ScraperManifest, start: HostMessage, options: RunOptions): Promise<RunOutcome> {
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS
  const tree = child.pid === undefined ? null : new ProcessTree(child.pid)
  const decoder = new LineDecoder(options)

  let exited = child.pid === undefined
  const exit = new Promise<void>((resolve) => {
    child.once('exit', () => {
      exited = true
      resolve()
    })
    child.once('error', () => resolve())
  })
  const exitWithin = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      void exit.then(() => {
        clearTimeout(timer)
        resolve()
      })
    })

  const send = (message: HostMessage): void => {
    if (child.stdin?.writable) child.stdin.write(encodeMessage(message))
  }

  return new Promise<RunOutcome>((resolve, reject) => {
    let settled = false
    let prompt: AbortController | null = null
    let drain: NodeJS.Timeout | undefined

    const stop = async (outcome: RunOutcome): Promise<void> => {
      if (!exited) await tree?.remember()
      if (outcome.status === 'failed') send({ type: 'cancel' })
      child.stdin?.end()
      if (!exited) await exitWithin(graceMs)
      if (!exited) {
        await tree?.kill('SIGTERM')
        await exitWithin(graceMs)
      }
      if (!exited) {
        await tree?.kill('SIGKILL')
        await exitWithin(graceMs)
      }
      tree?.sweep()
      child.stdout?.destroy()
      child.stderr?.destroy()
    }

    const settle = (outcome: RunOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(runTimer)
      clearTimeout(drain)
      options.signal?.removeEventListener('abort', onAbort)
      prompt?.abort()
      stop(outcome).then(() => resolve(outcome), reject)
    }
    const failed = (reason: FailureReason, exitCode?: number | null): void =>
      settle({ status: 'failed', reason, ...(exitCode === undefined ? {} : { exitCode }) })

    const complete = (raw: ScrapeResultDocument): void => {
      const result = validateResult(raw)
      settle({ status: 'completed', result, uploads: manifest.uploads.filter((set) => result[set] !== undefined) })
    }

    /** A callback that throws is the caller's bug; it must not take the run down. */
    const tell = (callback: () => void): void => {
      try {
        callback()
      } catch {
        // Ignored.
      }
    }

    const askForCode = (message: Extract<ScraperMessage, { type: 'code_request' }>): void => {
      if (prompt) return failed('protocol_error')
      const ask = options.onCodeRequest
      if (!ask) return failed('code_unanswered')
      const controller = new AbortController()
      prompt = controller
      const timer = setTimeout(() => failed('code_unanswered'), options.codeTimeoutMs ?? DEFAULT_CODE_TIMEOUT_MS)
      controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
      const { image, mime, attempt, max_attempts: maxAttempts } = message
      new Promise<string>((done) => done(ask({ image, mime, attempt, maxAttempts }, controller.signal))).then(
        (answer) => {
          if (settled || prompt !== controller) return
          const code = typeof answer === 'string' ? answer.trim() : ''
          if (code.length === 0 || code.length > MAX_CODE_CHARS || /\p{C}/u.test(code)) return failed('code_unanswered')
          clearTimeout(timer)
          prompt = null
          send({ type: 'code', request_id: message.request_id, code })
        },
        () => {
          if (prompt === controller) failed('code_unanswered')
        },
      )
    }

    const onLine = (line: string): boolean => {
      const message = parseScraperMessage(line)
      if (message?.type === 'stage') tell(() => options.onStage?.(message.stage))
      else if (message?.type === 'progress') {
        const { stage, done, total } = message
        tell(() => options.onProgress?.({ stage, done, total }))
      } else if (message?.type === 'code_request') askForCode(message)
      else if (message?.type === 'result') complete(message.result)
      return !settled
    }

    const onAbort = (): void => failed('cancelled')
    const runTimer = setTimeout(() => failed('timeout'), options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS)

    // Writing to a scraper that has gone is reported by its exit, not here.
    child.stdin?.on('error', () => {})
    child.stdout?.on('error', () => {})
    child.stderr?.on('error', () => {})
    // stderr is always read, so a chatty scraper cannot block on a full pipe.
    child.stderr?.on('data', (chunk: Buffer) => tell(() => options.onDiagnostics?.(chunk)))
    child.stdout?.on('data', (chunk: Buffer) => {
      // Still read after the outcome, so the scraper can finish writing and exit.
      if (settled) return
      try {
        decoder.push(chunk, onLine)
      } catch (error) {
        if (error instanceof LimitExceededError) failed('limit_exceeded')
        else if (error instanceof MalformedMessageError) failed('malformed_message')
        else failed('protocol_error')
      }
    })
    child.on('error', () => failed('spawn_failed'))
    // `close` means stdout has been read to the end; `exit` alone does not.
    child.once('close', (code) => failed('crashed', code))
    child.once('exit', (code) => {
      if (settled) return
      drain = setTimeout(() => failed('crashed', code), DRAIN_MS)
    })

    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted) return onAbort()
    send(start)
  })
}
