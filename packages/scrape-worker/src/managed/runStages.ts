/**
 * One execution, one student's ready stages, one portal session
 * (scraper-pipeline.md "Cloud Run first-load route"). Stages run in order on a
 * shared session; an outage or a missing security code ends the group and
 * reports every stage that did not start.
 */
import { createLog } from '../log.js'
import type { Env } from './credentials.js'
import { PORTAL_UNREACHABLE_MESSAGE } from './messages.js'
import { EXIT_LEASE_LOST, EXIT_SECURITY_CODE, type StageResult } from './runStage.js'
import type { PortalSessionOptions } from './stages/shared.js'
import type { Log } from './types.js'

export interface GroupStage {
  id: string
  kind: string
  attempt: number
}

const KINDS = ['initial_academics', 'timetable', 'private_details']
// Single execution: bootstrap leads, and the server hands back the first-load stages once it is done.
const BOOTSTRAP = 'bootstrap'
const CREDENTIAL_KEYS = ['SCRAPE_DD', 'SCRAPE_MM', 'SCRAPE_YYYY', 'SCRAPE_SECOND_FACTOR_TYPE', 'SCRAPE_SECOND_FACTOR_VALUE']

function validStages(usn: string, stages: unknown, kinds: string[]): stages is GroupStage[] {
  if (!Array.isArray(stages) || stages.length === 0 || stages.length > kinds.length) return false
  for (const stage of stages as (Partial<GroupStage> | null)[]) {
    if (!stage || typeof stage.kind !== 'string' || !kinds.includes(stage.kind)
      || stage.id !== `${usn}::${stage.kind}` || !Number.isInteger(stage.attempt) || (stage.attempt as number) < 1) return false
  }
  return new Set((stages as GroupStage[]).map((stage) => stage.kind)).size === stages.length
}

function sortStages(stages: GroupStage[]): GroupStage[] {
  return stages.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))
}

function requireCredentials(env: Env): void {
  for (const key of CREDENTIAL_KEYS) {
    if (!env[key]) throw new Error(`Missing required env var: ${key}`)
  }
}

/** The stages this execution was given, in the order they run. Throws when the list or the credentials are not usable. */
export function readStages(env: Env): GroupStage[] {
  let stages: unknown
  try {
    stages = JSON.parse(env.SCRAPE_STAGES || 'null')
  } catch {
    // The parser's message quotes the input, which names the student.
    throw new Error('SCRAPE_STAGES is not valid JSON')
  }
  const usn = env.SCRAPE_USN
  if (env.SCRAPE_SINGLE_EXECUTION === 'true') {
    if (!usn || !validStages(usn, stages, [BOOTSTRAP]) || stages.length !== 1) {
      throw new Error('Invalid single-execution SCRAPE_STAGES or SCRAPE_USN')
    }
    requireCredentials(env)
    return stages
  }
  if (!usn || !validStages(usn, stages, KINDS)) throw new Error('Invalid first-load SCRAPE_STAGES or SCRAPE_USN')
  requireCredentials(env)
  return sortStages(stages)
}

export interface RunStagesOptions {
  env: Env
  runStage: (options: { env: Env; sharedSession: unknown }) => Promise<StageResult>
  openSession: (options: PortalSessionOptions) => Promise<{ close(): Promise<void> }>
  updateJob: (jobId: string, fields: Record<string, unknown>) => Promise<unknown>
  /** A remaining stage's failure could not be reported; its lease will be reclaimed. */
  onReportError?: (() => void) | undefined
  /** The stages this execution owns: called with the initial list, and again with the first-load stages appended later. */
  onStages?: ((stages: GroupStage[]) => void) | undefined
  /** A job that needs nothing more from this execution: finished, failed and reported, or lost to another run. */
  onFinished?: ((jobId: string) => void) | undefined
  log?: Log | undefined
}

/** Resolves to the execution's exit code. */
export async function runStages({
  env,
  runStage,
  openSession,
  updateJob,
  onReportError,
  onStages,
  onFinished,
  log: logOption,
}: RunStagesOptions): Promise<number> {
  const log: Log = logOption ?? createLog('stages', [env.SCRAPE_USN, env.SCRAPE_SECOND_FACTOR_VALUE])
  const single = env.SCRAPE_SINGLE_EXECUTION === 'true'
  const stages = readStages(env)
  onStages?.([...stages])
  const session = await openSession({
    usn: env.SCRAPE_USN as string,
    dob: { dd: env.SCRAPE_DD as string, mm: env.SCRAPE_MM as string, yyyy: env.SCRAPE_YYYY as string },
    secondFactor: { type: env.SCRAPE_SECOND_FACTOR_TYPE as string, value: env.SCRAPE_SECOND_FACTOR_VALUE as string },
    log,
  })
  try {
    let exitCode = 0
    for (let i = 0; i < stages.length; i++) {
      const stage = stages[i] as GroupStage
      const result = await runStage({
        sharedSession: session,
        env: {
          ...env,
          SCRAPE_KIND: stage.kind,
          SCRAPE_JOB_ID: stage.id,
          SCRAPE_ATTEMPT: String(stage.attempt),
          SCRAPE_FORCE_REFRESH: 'false',
          // Bootstrap keeps the job's email-verification requirement; first-load stages never verify.
          SCRAPE_EMAIL_VERIFICATION_REQUIRED: stage.kind === BOOTSTRAP ? env.SCRAPE_EMAIL_VERIFICATION_REQUIRED || 'false' : 'false',
        },
      })
      if (result.code === 0 || Boolean(result.failure) || result.code === EXIT_LEASE_LOST) onFinished?.(stage.id)
      if (result.halted || result.code === EXIT_LEASE_LOST) return result.code
      if (single && stage.kind === BOOTSTRAP && result.code === 0 && result.firstLoadJobs?.length) {
        const next = result.firstLoadJobs
        if (!validStages(env.SCRAPE_USN as string, next, KINDS)) {
          // Their leases lapse and reclaim returns them to the queue; the sweep runs them separately.
          log('ERROR', 'The server returned invalid first-load stages; leaving them to lease reclaim.')
        } else {
          const appended = sortStages([...next])
          stages.push(...appended)
          onStages?.([...appended])
        }
      }
      if (result.code !== 0) exitCode ||= result.code
      if (result.unreachable || result.code === EXIT_SECURITY_CODE) {
        const fields = result.unreachable
          ? { status: 'error', message: PORTAL_UNREACHABLE_MESSAGE, retryable: true, portal_unreachable: true }
          : result.failure
        // Keep the remaining leases for reclaim if no failure is available.
        if (!fields) throw new Error('Security-code exit without its failure report')
        const remaining = stages.slice(i + 1)
        const reports = await Promise.allSettled(remaining.map((next) => updateJob(next.id, { ...fields, attempt: next.attempt })))
        reports.forEach((report, index) => {
          if (report.status === 'rejected') {
            if (onReportError) onReportError()
            else log('WARN', 'Could not report a remaining stage; its lease will be reclaimed.')
          } else {
            onFinished?.((remaining[index] as GroupStage).id)
          }
        })
        return result.unreachable ? (result.code || 1) : EXIT_SECURITY_CODE
      }
    }
    return exitCode
  } finally {
    await session.close().catch(() => {})
  }
}
