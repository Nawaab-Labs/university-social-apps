import type { Logger } from 'electron-updater'
import type { ActionError, ActionResult, UpdateState } from '../shared/ipc'
import {
  RELEASES_API_URL,
  rateLimitWaitMs,
  confirmsPick,
  downloadFolderUrl,
  hasPrereleasePart,
  parseReleases,
  pickRelease,
  releasePageUrl,
  type ReleaseInfo,
  type UpdateMode,
} from './updatePolicy'

/**
 * Updates (DESK-14): look for a newer release on start and once a day, tell the student what is
 * new, and download or install only after they click. Nothing here installs on its own: electron-updater's
 * `autoDownload` and `autoInstallOnAppQuit` are both off, and `allowDowngrade` stays off.
 *
 * The part of electron-updater this uses, so tests can stand in for it.
 */
export interface UpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowDowngrade: boolean
  allowPrerelease: boolean
  logger: Logger | null
  setFeedURL(options: { provider: 'generic'; url: string }): void
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

export interface UpdateControllerOptions {
  mode: UpdateMode
  currentVersion: string
  updater: UpdaterLike
  /** Requests are made here, in the main process. */
  fetch: (url: string, init: RequestInit) => Promise<Response>
  /** True while a fetch, a send or a sign-in is open: the app must not restart then. */
  busy: () => boolean
  onChange: () => void
  /** Called once per version when a background check finds it (the window may be hidden). */
  notifyAvailable?: (version: string) => void
  now?: () => Date
}

const DAY_MS = 24 * 60 * 60 * 1000
/** The least time between two checks that ask the network, whoever asked (a click, the daily timer). */
const MIN_GAP_MS = 5 * 60 * 1000
/** A short wait after start, so the window and the keychain prompt come first. */
const FIRST_CHECK_DELAY_MS = 8000

type Failure = Extract<ActionResult, { ok: false }>

function fail(error: ActionError, message: string): Failure {
  return { ok: false, error, message }
}

const RECENT = 'You checked a moment ago, so this shows that result.'
const RECENT_FAILED = 'The last check did not work a moment ago. Wait a few minutes, then try again.'
const CHECK_FAILED = 'Could not check for updates. Check your internet connection and try again later.'
const DOWNLOAD_FAILED = 'The update could not be downloaded. Check your internet connection and try again.'

/** GitHub said to slow down (403 or 429). */
class RateLimited extends Error {
  constructor(readonly until: number) {
    super('rate limited')
    this.name = 'RateLimited'
  }
}

function pausedMessage(until: number): string {
  return `GitHub asked the app to slow down, so update checks wait until ${new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
}

export class UpdateController {
  private current: UpdateState
  private offered: ReleaseInfo | null = null
  private checkedAt: Date | null = null
  private timers: NodeJS.Timeout[] = []
  private notified = new Set<string>()
  private lastPercent = -1
  /** When the last check that asked the network began (ms), and whether it worked. */
  private lastAttemptAt: number | null = null
  private lastAttemptOk = false
  /** The release list as GitHub last sent it, and its ETag, so a 304 can reuse it. */
  private cached: { etag: string; releases: ReleaseInfo[] } | null = null
  /** Until when (ms) GitHub asked us to stay away. */
  private pausedUntil: number | null = null

  constructor(private readonly options: UpdateControllerOptions) {
    this.current = options.mode === 'off' ? { phase: 'off' } : { phase: 'idle', checkedAt: null, checkFailed: false }
    const updater = options.updater
    // Never silent: the student chooses to download, and chooses again to restart.
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = false
    // The app never goes back to an older version.
    updater.allowDowngrade = false
    // Only meaningful for electron-updater's own GitHub provider, which this app does not use (see updatePolicy.ts);
    // set to the same rule `pickRelease` applies, so the two never disagree: a test build may see test builds.
    updater.allowPrerelease = hasPrereleasePart(options.currentVersion)
    // electron-updater's log lines can carry file addresses and server text; this app logs error names only.
    updater.logger = null
    updater.on('error', (error) => console.error('updater error:', errorCode(error)))
    updater.on('download-progress', ({ percent }) => {
      const whole = Math.floor(percent)
      if (this.current.phase !== 'downloading' || whole === this.lastPercent) return
      this.lastPercent = whole
      this.current = { ...this.current, percent: whole }
      options.onChange()
    })
  }

  get state(): UpdateState {
    return this.current
  }

  /** The release page for a build that cannot update itself, or null. */
  get pageUrl(): string | null {
    return this.current.phase === 'available' && this.current.manual && this.offered ? releasePageUrl(this.offered.tag) : null
  }

  /** Check shortly after start, then once a day. Quiet: a failed background check only shows in Settings. */
  start(): void {
    if (this.options.mode === 'off' || this.timers.length > 0) return
    // `check` never throws: it answers with a failure and logs the error's name.
    this.timers.push(setTimeout(() => void this.check({ background: true }), FIRST_CHECK_DELAY_MS).unref())
    this.timers.push(setInterval(() => void this.check({ background: true }), DAY_MS).unref())
  }

  stop(): void {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers = []
  }

  async check(options: { background?: boolean } = {}): Promise<ActionResult<{ note?: string }>> {
    if (this.options.mode === 'off') return fail('failed', 'Updates are not available in this version of the app.')
    // Never disturb a download in progress or one waiting for the restart.
    if (this.current.phase === 'checking' || this.current.phase === 'downloading' || this.current.phase === 'ready') return { ok: true }
    const nowMs = this.now().getTime()
    if (this.pausedUntil !== null) {
      // Quiet in the background; a click gets one plain line (Settings shows it too).
      if (nowMs < this.pausedUntil) return options.background ? { ok: true } : fail('rate_limited', pausedMessage(this.pausedUntil))
      this.pausedUntil = null
    }
    if (this.lastAttemptAt !== null && nowMs - this.lastAttemptAt < MIN_GAP_MS) {
      if (options.background) return { ok: true }
      return this.lastAttemptOk ? { ok: true, note: RECENT } : fail('network', RECENT_FAILED)
    }
    this.lastAttemptAt = nowMs
    this.lastAttemptOk = false
    const before = this.current
    this.current = { phase: 'checking' }
    this.options.onChange()
    try {
      const picked = await this.findRelease()
      this.checkedAt = this.now()
      this.lastAttemptOk = true
      if (picked === null) {
        this.offered = null
        this.current = { phase: 'idle', checkedAt: this.checkedAt.toISOString(), checkFailed: false }
      } else {
        this.offered = picked
        this.current = { phase: 'available', version: picked.version, notes: picked.notes, manual: this.options.mode === 'manual' }
        if (options.background && !this.notified.has(picked.version)) {
          this.notified.add(picked.version)
          this.options.notifyAvailable?.(picked.version)
        }
      }
      this.options.onChange()
      return { ok: true }
    } catch (error) {
      console.error('update check failed:', errorCode(error))
      const limited = error instanceof RateLimited ? error : null
      if (limited) this.pausedUntil = limited.until
      // A failed check must not take back an offer the student already saw.
      this.current =
        before.phase === 'available'
          ? before
          : {
              phase: 'idle',
              checkedAt: this.checkedAt?.toISOString() ?? null,
              checkFailed: limited === null,
              ...(limited ? { pausedUntil: new Date(limited.until).toISOString() } : {}),
            }
      this.options.onChange()
      if (limited) return options.background ? { ok: true } : fail('rate_limited', pausedMessage(limited.until))
      return fail('network', CHECK_FAILED)
    }
  }

  /** The student agreed to download. Only the release this app offered, only for macOS and AppImage builds. */
  async download(): Promise<ActionResult> {
    const state = this.current
    if (state.phase !== 'available' || state.manual || !this.offered) return fail('no_update', 'There is no update to download.')
    const version = state.version
    this.lastPercent = -1
    this.current = { phase: 'downloading', version, percent: 0 }
    this.options.onChange()
    try {
      await this.options.updater.downloadUpdate()
      this.current = { phase: 'ready', version }
      this.options.onChange()
      return { ok: true }
    } catch (error) {
      console.error('update download failed:', errorCode(error))
      this.current = { ...state, error: DOWNLOAD_FAILED }
      this.options.onChange()
      return fail('network', DOWNLOAD_FAILED)
    }
  }

  /** The student agreed to restart. Refused while a fetch, a send or a sign-in is open. */
  async install(): Promise<ActionResult> {
    if (this.current.phase !== 'ready') return fail('no_update', 'There is no downloaded update to install.')
    if (this.options.busy()) {
      return fail('update_busy', 'Finish what the app is doing first (a fetch, a send or a sign-in), then restart to update.')
    }
    this.options.updater.quitAndInstall(false, true)
    return { ok: true }
  }

  private now(): Date {
    return (this.options.now ?? (() => new Date()))()
  }

  /** The release list: from GitHub, or the copy from last time when GitHub answers 304 to our ETag. */
  private async listReleases(): Promise<ReleaseInfo[]> {
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json' }
    if (this.cached) headers['If-None-Match'] = this.cached.etag
    const response = await this.options.fetch(RELEASES_API_URL, { headers })
    if (response.status === 304 && this.cached) return this.cached.releases
    if (response.status === 403 || response.status === 429) {
      const wait = rateLimitWaitMs(response.headers.get('retry-after'), response.headers.get('x-ratelimit-reset'), this.now().getTime())
      throw new RateLimited(this.now().getTime() + wait)
    }
    if (!response.ok) throw new Error(`releases list answered ${response.status}`)
    const releases = parseReleases(await response.json())
    const etag = response.headers.get('etag')
    this.cached = etag ? { etag, releases } : null
    return releases
  }

  private async findRelease(): Promise<ReleaseInfo | null> {
    const picked = pickRelease(this.options.currentVersion, await this.listReleases())
    if (picked === null || this.options.mode === 'manual') return picked
    // Point electron-updater at that one release, and let it read the release's own update file. It must agree.
    this.options.updater.setFeedURL({ provider: 'generic', url: downloadFolderUrl(picked.tag) })
    const result = await this.options.updater.checkForUpdates()
    return confirmsPick(result, picked, this.options.currentVersion) ? picked : null
  }
}

/** Only a name or code, never the message: errors from the network can carry addresses. */
function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') return code
    if (error instanceof Error) return error.name
  }
  return 'unknown'
}
