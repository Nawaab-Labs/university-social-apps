/**
 * One login at a time for a student across stage processes
 * (portal-security-code.md SC-05), so two lanes do not both ask for a security
 * code. A holder whose login ended without a code leaves a short note, and a
 * stage that waited for it fails the same way instead of asking again.
 *
 * Nothing about the student is stored: names are a salted hash, and the files
 * hold a process id or a reason.
 */
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { PortalSecurityCodeError } from 'msrit-scraper/errors'
import type { Env } from './credentials.js'
import { SECURITY_CODE_MESSAGES } from './messages.js'
import type { Log, StageSignal } from './types.js'

const LOCK_WAIT_MARGIN_MS = 60_000
const LOCK_HEARTBEAT_MS = 15_000
const LOCK_STALE_MS = 60_000
const WAIT_HEARTBEAT_MS = 30_000
const FAILED_NOTE_MS = 3 * 60_000

const positive = (value: unknown, fallback: number): number => (Number(value) > 0 ? Math.floor(Number(value)) : fallback)

export interface LockSettings {
  enabled: boolean
  dir: string
  /** The longest a stage waits for another stage's login: every code attempt it may make, plus a margin. */
  waitMs: number
}

export function lockSettings(env: Env): LockSettings {
  return {
    enabled: (env.PORTAL_SESSION_REUSE ?? 'true').trim().toLowerCase() !== 'false',
    dir: env.PORTAL_SESSION_REUSE_DIR || path.join(tmpdir(), 'bu-portal-sessions'),
    waitMs: positive(env.PORTAL_SECURITY_CODE_MAX_ATTEMPTS, 3) * positive(env.PORTAL_SECURITY_CODE_WAIT_MS, 10_000) + LOCK_WAIT_MARGIN_MS,
  }
}

/** A directory of our own, mode 0700. One that another user owns, or a link, is refused. */
function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw new Error('The login lock directory is not usable.')
  chmodSync(dir, 0o700)
}

function filesFor(dir: string, usn: string): { lock: string; failed: string } {
  ensureDir(dir)
  const saltFile = path.join(dir, '.salt')
  try {
    writeFileSync(saltFile, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const key = createHash('sha256').update(`${usn.trim().toUpperCase()}${readFileSync(saltFile, 'utf8').trim()}`).digest('hex')
  return { lock: path.join(dir, `${key}.lock`), failed: path.join(dir, `${key}.failed`) }
}

function pidAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function isStale(file: string): boolean {
  let age = 0
  try {
    age = Date.now() - statSync(file).mtimeMs
    return age > LOCK_STALE_MS || !pidAlive((JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown }).pid)
  } catch (error) {
    // Gone is not stale. Unreadable is, unless brand new: its owner may still be writing.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT' && !(age < 5000)
  }
}

export interface LockHooks {
  emit?: (signal: StageSignal) => void
  /** Reports job progress while waiting, so the lease holds. */
  heartbeat?: (() => unknown) | undefined
  pollMs?: number
  heartbeatMs?: number
}

/** Resolves to null when the wait ran out; the caller then carries on without the lock. */
async function acquire(file: string, waitMs: number, { emit = () => {}, heartbeat, pollMs = 1000, heartbeatMs = WAIT_HEARTBEAT_MS }: LockHooks) {
  const token = randomBytes(8).toString('hex')
  const startedAt = Date.now()
  let waited = false
  let lastBeat = startedAt
  try {
    for (;;) {
      try {
        writeFileSync(file, JSON.stringify({ pid: process.pid, token }), { flag: 'wx', mode: 0o600 })
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
      if (isStale(file)) {
        rmSync(file, { force: true })
        continue
      }
      if (Date.now() - startedAt >= waitMs) return null
      if (!waited) {
        waited = true
        emit('awaiting_session')
      }
      if (heartbeat && Date.now() - lastBeat >= heartbeatMs) {
        lastBeat = Date.now()
        void Promise.resolve(heartbeat()).catch(() => {})
      }
      await sleep(pollMs)
    }
  } finally {
    if (waited) emit('session_done')
  }
  const timer = setInterval(() => {
    try { utimesSync(file, new Date(), new Date()) } catch { /* released */ }
  }, LOCK_HEARTBEAT_MS)
  timer.unref()
  return {
    waited,
    startedAt,
    release(): void {
      clearInterval(timer)
      try {
        // Only our own lock: a stale-lock takeover may have replaced it.
        if ((JSON.parse(readFileSync(file, 'utf8')) as { token?: string }).token === token) rmSync(file, { force: true })
      } catch { /* already gone */ }
    },
  }
}

function failedReason(file: string, since: number): string | null {
  try {
    const { reason, at } = JSON.parse(readFileSync(file, 'utf8')) as { reason: string; at: number }
    if (Object.hasOwn(SECURITY_CODE_MESSAGES, reason) && at >= since && Date.now() - at <= FAILED_NOTE_MS) return reason
  } catch { /* none */ }
  return null
}

/** Wraps `session.login()` in the student's lock. A directory that cannot be used never fails the job. */
export function installLoginLock(session: { login(): Promise<void> }, usn: string, settings: LockSettings, log: Log, hooks: LockHooks = {}): void {
  if (!settings.enabled) return
  const login = session.login.bind(session)
  session.login = async () => {
    let files: { lock: string; failed: string }
    let lock: Awaited<ReturnType<typeof acquire>>
    try {
      files = filesFor(settings.dir, usn)
      lock = await acquire(files.lock, settings.waitMs, hooks)
    } catch (error) {
      log('WARN', `The login lock is unavailable (${(error as NodeJS.ErrnoException).code ?? (error as Error).name}); logging in`)
      return login()
    }
    try {
      const reason = lock?.waited ? failedReason(files.failed, lock.startedAt) : null
      if (reason) throw new PortalSecurityCodeError(reason as 'timeout')
      rmSync(files.failed, { force: true })
      try {
        await login()
      } catch (error) {
        if (error instanceof PortalSecurityCodeError && lock) {
          try { writeFileSync(files.failed, JSON.stringify({ reason: error.reason, at: Date.now() }), { mode: 0o600 }) } catch { /* best effort */ }
        }
        throw error
      }
    } finally {
      lock?.release()
    }
  }
}
