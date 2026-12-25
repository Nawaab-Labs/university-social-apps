/**
 * Runs one pipeline stage for one claimed job: validates the job's env, runs
 * the stage module for its kind, keeps the job's lease and progress reported,
 * and turns any failure into the job's terminal or retryable status.
 */
import {
  asPortalError,
  ChromeNotInstalledError,
  PortalAuthError,
  PortalCompatibilityError,
  PortalIdentityBlockedError,
  PortalSecurityCodeError,
  PortalUnreachableError,
} from 'msrit-scraper/errors'
import { createLog, errorText } from '../log.js'
import type { WorkerApi } from './api.js'
import type { Env } from './credentials.js'
import { createLeaseWatchdog } from './leaseWatchdog.js'
import { stageMessage, studentMessage, userFacingFailureMessage } from './messages.js'
import { createSecurityCodeRelay } from './securityCodeRelay.js'
import { runAcademicHistory } from './stages/academicHistory.js'
import { runAcademics } from './stages/academics.js'
import { runBootstrap, type BootstrapOptions } from './stages/bootstrap.js'
import { runCoeCalendar } from './stages/coeCalendar.js'
import { runPrivateDetails } from './stages/privateDetails.js'
import type { WithPortalSession } from './stages/shared.js'
import { runTimetable } from './stages/timetable.js'
import type { Dob, JobReply, Log, SecondFactor, StageSignal } from './types.js'

/** Another run owns this job now: not a crash, and not a portal failure for the adaptive concurrency cap. */
export const EXIT_LEASE_LOST = 3
/** The login needed a security code and could not get one (SC-08). Kept out of the failure rate the same way as a lost lease. */
export const EXIT_SECURITY_CODE = 4

export type FirstLoadJob = NonNullable<JobReply['first_load_jobs']>[number]

/** The terminal or retryable status a failed stage reports for its job. */
export type JobFailure = {
  status: 'error'
  message: string
  retryable: boolean
  portal_unreachable?: true
}

export interface StageResult {
  code: number
  unreachable: boolean
  failure: JobFailure | null
  /** The stage was stopped from outside (lease lost or watchdog), not finished. */
  halted?: boolean
  /** The first-load stages the server handed back when this stage completed. */
  firstLoadJobs?: FirstLoadJob[]
}

/** What a stage module returns. Only these fields are read here. */
export interface StageOutcome {
  rateLimited?: boolean | undefined
  total?: number | undefined
  scraped?: number | undefined
  [key: string]: unknown
}

export type StageRunner = (options: BootstrapOptions) => Promise<StageOutcome>

// manual_refresh is the same attendance-and-CIE work as initial_academics at a lower priority.
const STAGE_RUNNERS: Record<string, StageRunner> = {
  bootstrap: runBootstrap,
  private_details: runPrivateDetails,
  initial_academics: runAcademics,
  timetable: runTimetable,
  coe_calendar: runCoeCalendar,
  academic_history: runAcademicHistory,
  manual_refresh: runAcademics,
}

export interface RunStageOptions {
  env: Env
  api: WorkerApi
  withPortalSession: WithPortalSession
  /** A session another stage opened; this stage neither opens nor closes it. */
  sharedSession?: unknown
  runners?: Record<string, StageRunner>
  log?: Log | undefined
  emit?: ((signal: StageSignal) => void) | undefined
}

type StopError = Error & { stageExitCode: number }

const stageExitCode = (error: unknown): number | undefined => (error as { stageExitCode?: number } | null | undefined)?.stageExitCode

/** Counts and timings only: the outcome also carries identifiers that do not belong in a log line. */
function completionDetails(outcome: StageOutcome): Record<string, unknown> {
  const details: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(outcome)) {
    if (typeof value === 'number') details[key] = value
    else if (key === 'timings_ms' && value !== null && typeof value === 'object') details[key] = value
    else if (key === 'failures' && Array.isArray(value)) details.failed = value.length
    else if (key === 'reused' && typeof value === 'boolean') details[key] = value
  }
  return details
}

export async function runPipelineStage({
  env,
  api,
  withPortalSession,
  sharedSession,
  runners = STAGE_RUNNERS,
  log: logOption,
  emit = () => {},
}: RunStageOptions): Promise<StageResult> {
  const { SCRAPE_KIND, SCRAPE_JOB_ID, SCRAPE_USN, SCRAPE_DD, SCRAPE_MM, SCRAPE_YYYY, SCRAPE_SECOND_FACTOR_TYPE, SCRAPE_SECOND_FACTOR_VALUE } = env
  const log: Log = logOption ?? createLog(SCRAPE_KIND || 'stage', [SCRAPE_USN, SCRAPE_SECOND_FACTOR_VALUE])

  const run = SCRAPE_KIND && Object.hasOwn(runners, SCRAPE_KIND) ? runners[SCRAPE_KIND] : undefined
  if (!SCRAPE_KIND || !run) {
    log('ERROR', `Missing or unknown SCRAPE_KIND: ${SCRAPE_KIND ?? ''}`)
    return { code: 1, unreachable: false, failure: null }
  }
  if (!SCRAPE_JOB_ID || !SCRAPE_USN || !SCRAPE_DD || !SCRAPE_MM || !SCRAPE_YYYY || !SCRAPE_SECOND_FACTOR_TYPE || !SCRAPE_SECOND_FACTOR_VALUE) {
    log('ERROR', 'Missing required env vars: SCRAPE_JOB_ID, SCRAPE_USN, SCRAPE_DD, SCRAPE_MM, SCRAPE_YYYY, SCRAPE_SECOND_FACTOR_TYPE, SCRAPE_SECOND_FACTOR_VALUE')
    return { code: 1, unreachable: false, failure: null }
  }

  const kind: string = SCRAPE_KIND
  const runStageModule: StageRunner = run
  const jobId: string = SCRAPE_JOB_ID
  const usn: string = SCRAPE_USN
  const dob: Dob = { dd: SCRAPE_DD, mm: SCRAPE_MM, yyyy: SCRAPE_YYYY }
  const secondFactor: SecondFactor = { type: SCRAPE_SECOND_FACTOR_TYPE, value: SCRAPE_SECOND_FACTOR_VALUE }
  const emailVerificationRequired = env.SCRAPE_EMAIL_VERIFICATION_REQUIRED === 'true'
  const queueProgress = env.SCRAPE_QUEUE_PROGRESS === 'true'
  // The timetable, CoE and academic-history lanes read this: the first two
  // scrape shared pages, the third a page only its own student ever sees.
  const forceRefresh = env.SCRAPE_FORCE_REFRESH === 'true'
  // The job's `attempts` value from the claim, sent on every update so the
  // server can refuse writes from a run that lost its lease.
  const attempt = /^\d+$/.test(env.SCRAPE_ATTEMPT ?? '') ? Number(env.SCRAPE_ATTEMPT) : undefined

  // Progress callbacks may catch errors; race the stage so a lost lease still
  // stops the caller immediately. Gate later PATCHes from any unfinished work.
  let stopped: StopError | null = null
  let rejectStopped: (error: unknown) => void = () => {}
  const interrupted = new Promise<never>((_, reject) => { rejectStopped = reject })
  const stop = (code: number): StopError => {
    if (!stopped) {
      stopped = Object.assign(new Error('Stage stopped'), { stageExitCode: code })
      rejectStopped(stopped)
    }
    return stopped
  }

  const exitLeaseLost = (): never => {
    log('WARN', 'This run no longer holds the job lease; another run owns it. Stopping.')
    throw stop(EXIT_LEASE_LOST)
  }

  const isLeaseLost = (error: unknown): boolean => (error as { status?: number } | null | undefined)?.status === 409

  // Fires only when the server is renewing leases and this stage has stopped
  // reporting progress. Fail while the lease is still ours, so the job goes
  // back to the queue with backoff now rather than being claimed again
  // behind this run's back once the lease lapses.
  const watchdog = createLeaseWatchdog({
    onExpire: () => {
      log('ERROR', 'No progress before the job lease ran out; stopping so the job can be retried.')
      patchJob({ status: 'error', message: 'Stage stopped: no progress before its lease ran out.', retryable: true })
        .catch(() => {})
        .finally(() => stop(1))
    },
  })

  /** Every PATCH goes through here: it carries the attempt and feeds the watchdog. */
  async function patchJob(fields: Record<string, unknown>): Promise<JobReply | null> {
    if (stopped) throw stopped
    try {
      const reply = await api.updatePipelineJob(jobId, attempt !== undefined ? { ...fields, attempt } : fields)
      watchdog.observe(reply)
      return reply
    } catch (err) {
      if (isLeaseLost(err)) exitLeaseLost()
      throw err
    }
  }

  // The portal's security code goes to the student through the server
  // (SC-04). While a stage waits it reports `awaiting_security_code` through
  // patchJob, so the lease watchdog sees it and the job's status does not
  // look stalled.
  const securityCodeRelay = createSecurityCodeRelay({
    env,
    api: {
      createSecurityCodeChallenge: async (body) => {
        if (stopped) throw stopped
        try {
          return await api.createSecurityCodeChallenge(body)
        } catch (err) {
          if (isLeaseLost(err)) exitLeaseLost()
          throw err
        }
      },
      getSecurityCodeChallenge: (challengeId) => api.getSecurityCodeChallenge(challengeId),
      postSecurityCodeOutcome: (challengeId, outcome) => api.postSecurityCodeOutcome(challengeId, outcome),
    },
    jobId,
    jobSource: 'pipeline',
    jobKind: kind,
    jobAttempt: attempt,
    emit,
    onWaiting: () => patchJob({
      stage: 'awaiting_security_code',
      ...(queueProgress ? { message: stageMessage('awaiting_security_code') } : {}),
    }),
    onResume: () => patchJob({
      stage: 'login',
      ...(queueProgress ? { message: stageMessage('login') } : {}),
    }),
  })

  // The server's reply to the completion PATCH. A single-execution sign-up
  // reads the first-load stages it was handed from here.
  let doneReply: JobReply | null = null
  async function main(): Promise<void> {
    const onStage = async (stage: string): Promise<void> => {
      try {
        await patchJob({ stage, ...(queueProgress ? { message: stageMessage(stage) } : {}) })
      } catch (err) {
        log('ERROR', `Stage update failed: ${errorText(err)}`)
      }
    }
    // A stage waiting on another stage's login for the same student (SC-05)
    // reports progress so its lease holds.
    const waitHeartbeat = (): Promise<void> => onStage('login')
    // Counts only: the stage's message stays, and apps render the count themselves.
    const onProgress = async (scraped: number, total: number): Promise<void> => {
      try {
        await patchJob({ scraped_courses: scraped, total_courses: total })
      } catch (err) {
        log('ERROR', `Progress update failed: ${errorText(err)}`)
      }
    }
    // Only meaningful for bootstrap; the other stage modules never call it.
    const verifyEmail = async (email: string): Promise<boolean> => {
      const reply = await api.verifyPipelineEmail(jobId, email)
      return Boolean(reply?.matched)
    }

    const outcome = await runStageModule({
      api,
      withPortalSession,
      sharedSession,
      securityCodeRelay,
      waitHeartbeat,
      usn,
      jobId,
      batchedCourseResults: env.SCRAPE_BATCHED_COURSE_RESULTS === 'true',
      dob,
      secondFactor,
      log,
      onStage,
      onProgress,
      emailVerificationRequired,
      verifyEmail,
      forceRefresh,
    })
    if (stopped) throw stopped
    log('INFO', 'Stage completed', completionDetails(outcome))
    if (outcome.rateLimited) emit('rate_limited')
    watchdog.stop()
    doneReply = await patchJob({
      status: 'done',
      message: 'Stage completed',
      ...(outcome.total !== undefined ? { total_courses: outcome.total, scraped_courses: outcome.scraped } : {}),
    })
  }

  try {
    await Promise.race([main(), interrupted])
    const firstLoadJobs = (doneReply as JobReply | null)?.first_load_jobs
    return { code: 0, unreachable: false, failure: null, ...(Array.isArray(firstLoadJobs) ? { firstLoadJobs } : {}) }
  } catch (rawErr) {
    const haltCode = stageExitCode(rawErr)
    if (haltCode) return { code: haltCode, halted: true, unreachable: false, failure: null }
    watchdog.stop()
    log('ERROR', `Stage failed: ${errorText(rawErr)}`)
    const err = asPortalError(rawErr)
    const flags = err as unknown as { rateLimited?: boolean; retryable?: boolean; mugshotInfraFailure?: boolean }
    if (flags.rateLimited) emit('rate_limited')
    if (err instanceof PortalUnreachableError) emit('unreachable')
    if (err instanceof PortalIdentityBlockedError) emit('identity_blocked')

    // Infrastructure failures are retried and alerted rather than creating one
    // review case per user; the alert is this operational event. A missing
    // mugshot gets none: it is an expected, if uncommon, real-world case. The
    // server's PATCH handler recognizes the "Mugshot missing:" message prefix
    // and creates the identity-exception case once the failure is terminal.
    if (flags.mugshotInfraFailure) {
      void Promise.resolve()
        .then(() => api.postOperationalEvent({
          worker_id: env.WORKER_ID || null,
          severity: 'ERROR',
          error_class: 'MugshotInfraFailure',
          message: `Bootstrap stage: ${errorText(rawErr)}`.slice(0, 300),
        }))
        .catch(() => {})
    }

    // A rejected USN/DOB/second-factor will never succeed on retry; every
    // other failure (portal hiccup, timeout, transient mugshot fetch error)
    // is worth another attempt. A stage can also mark its own failure
    // terminal via `err.retryable = false`.
    const portalUnreachable = err instanceof PortalUnreachableError
    // A missing security code is not the student's credentials and not the
    // portal: its message is the student-facing one (SC-08), it is never
    // retried, and it is no rate-limit signal.
    const securityCode = err instanceof PortalSecurityCodeError
    // msrit-scraper marks its own PortalCompatibilityError and ChromeNotInstalledError
    // `retryable = false`. This pipeline retries both (a bad page or a worker
    // Chrome that failed to start is usually transient), so that flag is ignored for them.
    const packageFlag = err instanceof PortalCompatibilityError || err instanceof ChromeNotInstalledError ? undefined : flags.retryable
    const retryable = portalUnreachable || (packageFlag === false || securityCode ? false : !(err instanceof PortalAuthError))
    const failure: JobFailure = {
      status: 'error',
      message: userFacingFailureMessage(studentMessage(err)),
      retryable,
      ...(portalUnreachable ? { portal_unreachable: true as const } : {}),
    }
    try {
      await patchJob(failure)
    } catch (patchErr) {
      const code = stageExitCode(patchErr)
      if (code) return { code, unreachable: portalUnreachable, failure }
    }
    return { code: securityCode ? EXIT_SECURITY_CODE : 1, unreachable: portalUnreachable, failure }
  } finally {
    watchdog.stop()
  }
}
