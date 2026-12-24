/**
 * The long-running queue worker (scraper-pipeline.md "Priority-lane pipeline"):
 * claims jobs, runs each stage in a child process, backs off when the portal
 * refuses, and on shutdown gives unfinished jobs back (scrape-worker.md SW-05).
 */
import { statfsSync } from 'node:fs'
import os from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { errorText, createLog } from '../log.js'
import type { WorkerApi } from './api.js'
import type { Env } from './credentials.js'
import { createPipelinePoller, type PollResult } from './poller.js'
import { EXIT_LEASE_LOST, EXIT_SECURITY_CODE } from './runStage.js'
import type { SpawnStage, StageHandle } from './spawnStage.js'
import type { Log, PipelineJob, StageSignal } from './types.js'

const HEARTBEAT_INTERVAL_MS = 30_000
// The server caps a code wait at 15 minutes: only a wedged child outlasts this.
const CODE_WAIT_BACKSTOP_MS = 20 * 60_000
const FAILURE_WINDOW = 10
const FAILURE_RATE_THRESHOLD = 0.4

const positive = (value: unknown, fallback: number): number => (Number(value) > 0 ? Number(value) : fallback)

function hostStats(): Record<string, number> | null {
  try {
    const disk = statfsSync('/')
    return {
      cpu_load_1m: os.loadavg()[0] ?? 0,
      mem_used_pct: ((os.totalmem() - os.freemem()) / os.totalmem()) * 100,
      disk_used_pct: disk.blocks ? Math.round(((disk.blocks - disk.bfree) / disk.blocks) * 100) : 0,
      uptime_s: os.uptime(),
    }
  } catch {
    return null
  }
}

interface Running {
  job: PipelineJob
  handle: StageHandle
}

export function createWorker({ env, api, spawnStage, log: logOption }: { env: Env; api: WorkerApi; spawnStage: SpawnStage; log?: Log }) {
  const workerId = env.WORKER_ID || `worker-${os.hostname()}`
  const log = logOption ?? createLog(workerId)
  const maxConcurrent = Math.floor(positive(env.PIPELINE_MAX_CONCURRENT, 4))
  const stageMaxMs = positive(env.PIPELINE_STAGE_MAX_MS, 30 * 60_000)
  const recoveryMs = positive(env.PIPELINE_RECOVERY_INTERVAL_MS, 5 * 60_000)
  const maxWaiting = Math.floor(positive(env.PORTAL_SECURITY_CODE_MAX_WAITING, 4))
  const maxSessionWaiting = Math.max(1, maxConcurrent * 6)
  const sessionWaitMs = positive(env.PORTAL_SECURITY_CODE_MAX_ATTEMPTS, 3) * positive(env.PORTAL_SECURITY_CODE_WAIT_MS, 10_000) + 6 * 60_000
  const graceMs = positive(env.SHUTDOWN_GRACE_MS, 20_000)

  const running = new Map<string, Running>()
  let waitingCode = 0
  let waitingSession = 0
  let cap = maxConcurrent
  let capSettledAt = Date.now()
  let pausedUntil = 0
  let stopping = false
  let claiming: Promise<unknown> = Promise.resolve()
  let queueProgress = false
  let batchedResults = false
  let heartbeatTimer: NodeJS.Timeout | undefined
  const outcomes: boolean[] = []

  function report(errorClass: string, message: string): void {
    void Promise.resolve()
      .then(() => api.postOperationalEvent({ worker_id: workerId, severity: 'ERROR', error_class: errorClass, message }))
      .catch(() => {})
  }
  function error(message: string): void {
    log('ERROR', message)
    report('LocalWorkerError', message)
  }

  function reduceCap(reason: string): void {
    const before = cap
    cap = Math.max(1, Math.floor(cap / 2))
    capSettledAt = Date.now()
    if (cap !== before) log('WARN', `Portal rate-limit signal (${reason}); concurrency cap reduced ${before} -> ${cap}`)
  }
  function recordOutcome(success: boolean): void {
    outcomes.push(success)
    if (outcomes.length > FAILURE_WINDOW) outcomes.shift()
    if (outcomes.length < 5) return
    const rate = outcomes.filter((ok) => !ok).length / outcomes.length
    if (rate <= FAILURE_RATE_THRESHOLD) return
    reduceCap(`${Math.round(rate * 100)}% of last ${outcomes.length} jobs failed`)
    outcomes.length = 0
  }
  function recoverCap(): void {
    if (cap >= maxConcurrent || Date.now() - capSettledAt < recoveryMs) return
    cap += 1
    capSettledAt = Date.now()
    log('INFO', `No portal rate-limit signal for a while; concurrency cap raised to ${cap}`)
  }

  function run(job: PipelineJob): void {
    let sawRateLimit = false
    let waitingFor: 'code' | 'session' | null = null
    let budgetMs = stageMaxMs
    let armedAt = Date.now()
    let timer: NodeJS.Timeout | undefined
    let closed = false
    const arm = (ms: number): void => {
      if (closed) return
      clearTimeout(timer)
      armedAt = Date.now()
      timer = setTimeout(() => {
        error(`A ${job.kind} stage ran past its limit; killing it to free its slot`)
        void entry.handle.kill()
      }, ms)
    }
    const wait = (next: 'code' | 'session' | null): void => {
      if (closed && next !== null) return
      if (next === waitingFor) return
      if (waitingFor === 'code') waitingCode -= 1
      if (waitingFor === 'session') waitingSession -= 1
      // Waiting for a code or another stage's login does not count as working time.
      if (waitingFor === null) budgetMs = Math.max(0, budgetMs - (Date.now() - armedAt))
      waitingFor = next
      if (next === 'code') waitingCode += 1
      if (next === 'session') waitingSession += 1
      if (next === null) {
        arm(budgetMs)
        poller.wake()
      } else arm(next === 'code' ? CODE_WAIT_BACKSTOP_MS : sessionWaitMs)
    }
    const onSignal = (signal: StageSignal): void => {
      if (signal === 'awaiting_code') wait('code')
      else if (signal === 'awaiting_session') wait('session')
      else if (signal === 'code_done' || signal === 'session_done') wait(null)
      else if (signal === 'rate_limited') sawRateLimit = true
      else if (signal === 'identity_blocked') error('The portal refused our browser. Platform-wide, not the student\'s credentials; see the scraper-failure runbook.')
      else if (signal === 'unreachable') {
        pausedUntil = Date.now() + recoveryMs
        log('WARN', `Portal unreachable; pausing claims for ${Math.round(recoveryMs / 1000)}s`)
      }
    }

    log('INFO', `Running a ${job.kind} stage (${running.size + 1}/${cap} slots)`)
    const handle = spawnStage({
      SCRAPE_KIND: job.kind,
      SCRAPE_USN: job.usn,
      SCRAPE_DD: job.dob_dd,
      SCRAPE_MM: job.dob_mm,
      SCRAPE_YYYY: job.dob_yyyy,
      SCRAPE_SECOND_FACTOR_TYPE: job.second_factor_type,
      SCRAPE_SECOND_FACTOR_VALUE: job.second_factor_value,
      SCRAPE_JOB_ID: job.id,
      SCRAPE_ATTEMPT: String(job.attempts ?? ''),
      SCRAPE_BATCHED_COURSE_RESULTS: String(batchedResults),
      SCRAPE_QUEUE_PROGRESS: String(queueProgress),
      SCRAPE_EMAIL_VERIFICATION_REQUIRED: String(job.email_verification_required === true),
      SCRAPE_FORCE_REFRESH: String(job.force_refresh === true),
      WORKER_ID: workerId,
    }, onSignal)
    const entry: Running = { job, handle }
    running.set(job.id, entry)
    arm(budgetMs)

    void handle.done.then((code) => {
      closed = true
      clearTimeout(timer)
      wait(null)
      // While stopping, a killed stage stays listed so that its job is released.
      if (stopping && code === null) return
      running.delete(job.id)
      log('INFO', `A ${job.kind} stage exited with code ${code}`)
      if (code === EXIT_LEASE_LOST || code === EXIT_SECURITY_CODE) {
        // Neither says anything about the portal, so both stay out of the failure window.
        poller.wake()
        return
      }
      recordOutcome(code === 0)
      if (sawRateLimit) reduceCap('429/503 seen')
      if (code !== 0) report('PipelineStageCrashed', `A ${job.kind} stage exited with code ${code}`)
      poller.wake()
    })
  }

  async function release(job: PipelineJob): Promise<void> {
    try {
      const released = await api.releasePipelineJob(job.id, job.attempts)
      log('INFO', released ? `Released a ${job.kind} job` : `Could not release a ${job.kind} job; its lease will lapse`)
    } catch (err) {
      log('WARN', `Releasing a ${job.kind} job failed (${errorText(err)}); its lease will lapse`)
    }
  }

  async function poll(): Promise<PollResult | undefined> {
    recoverCap()
    if (stopping || Date.now() < pausedUntil) return { idle: true }
    let claimed = false
    try {
      while (!stopping && running.size - waitingCode - waitingSession < cap && waitingCode < maxWaiting && waitingSession < maxSessionWaiting) {
        const job = await api.claimPipelineJob(workerId)
        if (!job) return { idle: !claimed }
        // Claimed while shutting down: hand it straight back.
        if (stopping) {
          await release(job)
          return { idle: true }
        }
        claimed = true
        run(job)
      }
    } catch (err) {
      error(`Claiming failed: ${errorText(err)}`)
    }
    return undefined
  }

  const poller = createPipelinePoller(() => {
    const next = poll()
    claiming = next
    return next
  }, { intervalMs: positive(env.POLL_INTERVAL_MS, 5000) })

  async function heartbeat(): Promise<void> {
    try {
      const reply = await api.heartbeat(workerId, hostStats(), env.WORKER_COMMIT || 'unknown')
      if (stopping) return
      poller.configure(reply)
      queueProgress = reply?.pipeline_progress_enabled === true
      batchedResults = reply?.batched_course_results === true
    } catch (err) {
      // A failed or old server reply cannot leave a faster rollout enabled.
      poller.configure(undefined)
      queueProgress = false
      batchedResults = false
      error(`Heartbeat failed: ${errorText(err)}`)
    }
  }

  return {
    start(): void {
      log('INFO', `Claiming jobs (starting at ${cap} concurrent)`)
      void poller.start()
      void heartbeat()
      heartbeatTimer = setInterval(() => void heartbeat(), HEARTBEAT_INTERVAL_MS)
    },
    /** Stops claiming, waits a bounded time, kills what is left, then releases it. */
    async stop(): Promise<void> {
      stopping = true
      poller.stop()
      clearInterval(heartbeatTimer)
      const deadline = sleep(graceMs, undefined, { ref: false })
      await Promise.race([claiming.then(() => Promise.all([...running.values()].map((entry) => entry.handle.done))), deadline])
      const left = [...running.values()]
      await Promise.all(left.map(async ({ handle }) => {
        await handle.kill()
        await Promise.race([handle.done, sleep(2000, undefined, { ref: false })])
      }))
      // A stage that finished by itself in the meantime has left the map.
      await Promise.all(left.filter(({ job }) => running.has(job.id)).map(({ job }) => release(job)))
      running.clear()
      await Promise.resolve(api.removeHeartbeat(workerId)).catch(() => {})
    },
  }
}
