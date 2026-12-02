import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { DEFAULT_OCR_ENDPOINT, type LocalOcrConsent, type LocalOcrState } from '../shared/ipc'

export interface OcrChild {
  once(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  kill(signal: NodeJS.Signals): boolean
}

export interface LocalOcrDeps {
  resourcesPath: string
  platform?: NodeJS.Platform
  onChange(): void
  spawn?: (file: string, args: string[]) => OcrChild
  portAvailable?: () => Promise<boolean>
  health?: (signal: AbortSignal) => Promise<unknown>
  readinessMs?: number
  pollMs?: number
  stopMs?: number
  restartMs?: number
}

/** Binding checks occupancy only; no pre-existing process is adopted or signalled. */
async function portAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen({ host: '127.0.0.1', port: 8765, exclusive: true }, () => server.close(() => resolve(true)))
  })
}

function aborted(): Error { return new Error('Local OCR request cancelled') }

/** Let one caller stop waiting without stopping a service shared with other local scrapers. */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    void promise.catch(() => undefined)
    return Promise.reject(aborted())
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(aborted())
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** Owns exactly one bundled child. No shell, Python discovery, installation or runtime downloads. */
export class LocalOcrService {
  private current: LocalOcrState = { status: 'pending', endpoint: DEFAULT_OCR_ENDPOINT, message: 'Choose whether to enable on-device OCR.' }
  private allowed = false
  private quitting = false
  private generation = 0
  private child: OcrChild | null = null
  private childExited: Promise<void> = Promise.resolve()
  private starting: Promise<void> | null = null
  private startingGeneration = 0
  private stopping: Promise<void> | null = null
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private restarts = 0
  private failed = false
  private readinessAbort: AbortController | null = null

  constructor(private readonly deps: LocalOcrDeps) {}

  get state(): LocalOcrState { return { ...this.current } }

  async setConsent(consent: LocalOcrConsent): Promise<void> {
    const newlyAllowed = !this.allowed && consent === 'allowed'
    this.allowed = consent === 'allowed'
    if (!this.allowed) {
      await this.stopChild()
      this.setState(consent === 'pending' ? 'pending' : 'disabled', consent === 'pending' ? 'Choose whether to enable on-device OCR.' : 'On-device OCR is disabled.')
      return
    }
    if (newlyAllowed) { this.restarts = 0; this.failed = false }
    // Permission starts the shared endpoint even when this app uses Manual or External.
    try { await this.ensureReady() } catch { /* Safe status already explains the failure. */ }
  }

  async ensureReady(signal?: AbortSignal): Promise<void> {
    if (!this.allowed || this.quitting) throw new Error('On-device OCR permission is required')
    if (signal?.aborted) throw aborted()
    if (this.failed) throw new Error('On-device OCR must be enabled again to retry')
    if (this.current.status === 'ready' && this.child) return
    if (this.starting && this.startingGeneration !== this.generation) {
      await abortable(this.starting.catch(() => undefined), signal)
      return this.ensureReady(signal)
    }
    if (!this.starting) {
      this.startingGeneration = this.generation
      const start = this.startChild()
      this.starting = start
      void start.finally(() => { if (this.starting === start) this.starting = null }).catch(() => undefined)
    }
    return abortable(this.starting, signal)
  }

  async stop(): Promise<void> {
    this.quitting = true
    this.allowed = false
    await this.stopChild()
    this.setState('stopped', 'On-device OCR has stopped.')
  }

  private setState(status: LocalOcrState['status'], message: string): void {
    this.current = { status, endpoint: DEFAULT_OCR_ENDPOINT, message }
    this.deps.onChange()
  }

  private async startChild(): Promise<void> {
    if (this.stopping) await this.stopping
    const generation = this.generation
    const valid = (): boolean => generation === this.generation && this.allowed && !this.quitting
    if (!valid()) throw aborted()
    this.setState('starting', 'Starting on-device OCR. The first start can take up to 30 seconds.')
    try {
      if (!(await (this.deps.portAvailable ?? portAvailable)())) {
        if (valid()) this.setState('error', 'Port 8765 is already in use. Close the other service, then disable and enable on-device OCR to retry. The other service was left running.')
        throw new Error('Local OCR port occupied')
      }
      if (!valid()) throw aborted()
      const instanceId = randomUUID()
      const spawnHelper = this.deps.spawn ?? ((file, args) => spawn(file, args, { shell: false, stdio: 'ignore', windowsHide: true }))
      const executable = (this.deps.platform ?? process.platform) === 'win32' ? 'msrit-ocr.exe' : 'msrit-ocr'
      const child = spawnHelper(join(this.deps.resourcesPath, 'ocr', executable), ['--port', '8765', '--instance-id', instanceId, '--parent-pid', String(process.pid)])
      this.child = child
      let exited = false
      this.childExited = new Promise((resolve) => {
        const end = (): void => {
          if (exited) return
          exited = true
          resolve()
          if (this.child !== child) return
          this.child = null
          if (valid() && this.current.status === 'ready') {
            this.setState('error', 'On-device OCR stopped unexpectedly. Trying to restart it.')
            this.scheduleRestart()
          }
        }
        child.once('error', end)
        child.once('exit', end)
      })
      const controller = new AbortController()
      this.readinessAbort = controller
      const timeout = setTimeout(() => controller.abort(), this.deps.readinessMs ?? 30_000)
      try {
        while (valid() && !exited && !controller.signal.aborted) {
          try {
            const health = this.deps.health ?? (async (signal: AbortSignal) => {
              const response = await fetch('http://127.0.0.1:8765/healthz', { signal, redirect: 'error' })
              if (!response.ok) throw new Error('Health unavailable')
              return response.json()
            })
            const value = await abortable(health(AbortSignal.any([controller.signal, AbortSignal.timeout(1000)])), controller.signal)
            if (typeof value === 'object' && value !== null) {
              const body = value as Record<string, unknown>
              if (body.status === 'ok' && body.service === 'msrit-ocr' && body.protocol_version === 1 && body.instance_id === instanceId && valid() && !exited && !controller.signal.aborted) {
                this.setState('ready', 'On-device OCR is ready. Images stay on this computer.')
                return
              }
            }
          } catch { /* The frozen runtime may still be loading its bundled models. */ }
          await abortable(new Promise<void>((resolve) => setTimeout(resolve, this.deps.pollMs ?? 200)), controller.signal)
        }
        throw new Error('Local OCR did not become ready')
      } finally {
        clearTimeout(timeout)
        if (this.readinessAbort === controller) this.readinessAbort = null
      }
    } catch {
      if (valid()) {
        this.failed = true
        const message = this.current.status === 'error' ? this.current.message : 'On-device OCR could not start. Use Manual or External, or disable and enable on-device OCR to retry.'
        await this.terminateChild()
        this.setState('error', message)
      }
      throw new Error('On-device OCR is unavailable')
    }
  }

  private scheduleRestart(): void {
    if (this.restarts >= 2) {
      this.failed = true
      this.setState('error', 'On-device OCR keeps stopping. Use Manual or External, or disable and enable on-device OCR to retry.')
      return
    }
    this.restarts++
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.allowed && !this.quitting) void this.ensureReady().catch(() => undefined)
    }, this.deps.restartMs ?? 1000)
  }

  private async stopChild(): Promise<void> {
    this.generation++
    this.readinessAbort?.abort()
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
    if (!this.stopping) {
      const stop = this.terminateChild()
      this.stopping = stop
      void stop.finally(() => { if (this.stopping === stop) this.stopping = null }).catch(() => undefined)
    }
    await this.stopping
  }

  private async terminateChild(): Promise<void> {
    const child = this.child
    if (!child) return
    const exited = this.childExited
    const wait = async (): Promise<boolean> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([exited.then(() => true), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), this.deps.stopMs ?? 2000) })])
      } finally { if (timer) clearTimeout(timer) }
    }
    // Remove ownership first: intentional exits must never trigger restart.
    this.child = null
    try { child.kill('SIGTERM') } catch { /* Already gone. */ }
    if (!(await wait())) {
      try { child.kill('SIGKILL') } catch { /* Already gone. */ }
      await wait()
    }
  }
}
