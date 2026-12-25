/**
 * One execution for one student, as Cloud Run runs it: a single stage
 * (`SCRAPE_KIND`) or the ready first-load stages (`SCRAPE_STAGES`) on one
 * portal session. On shutdown the unfinished jobs are released.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { createLog, errorText } from '../log.js'
import type { WorkerApi } from './api.js'
import type { Env } from './credentials.js'
import { createWithPortalSession, openPortalSession } from './portalSession.js'
import { runPipelineStage } from './runStage.js'
import { runStages, type GroupStage } from './runStages.js'
import type { StageSignal } from './types.js'

export function createExecution({ env, api, open = openPortalSession }: { env: Env; api: WorkerApi; open?: typeof openPortalSession }) {
  const log = createLog('execution', [env.SCRAPE_USN, env.SCRAPE_SECOND_FACTOR_VALUE])
  const unfinished = new Map<string, number | undefined>()
  let stopping = false

  // Once stopping, a stage that fails because it is being torn down must not use up the job's attempt.
  const gated: WorkerApi = {
    ...api,
    updatePipelineJob: async (jobId, fields) => {
      if (stopping && fields.status === 'error') return null
      return api.updatePipelineJob(jobId, fields)
    },
  }
  const emit = (signal: StageSignal): void => { if (signal === 'identity_blocked') log('ERROR', 'The portal refused our browser.') }
  const withPortalSession = createWithPortalSession({ env, emit, open })
  const stage = (stageEnv: Env, sharedSession?: unknown) =>
    runPipelineStage({ env: stageEnv, api: gated, withPortalSession, sharedSession, emit })

  let finished: Promise<number> | null = null

  return {
    run(): Promise<number> {
      if (env.SCRAPE_STAGES) {
        finished = runStages({
          env,
          log,
          runStage: ({ env: stageEnv, sharedSession }) => (stopping ? Promise.resolve({ code: 3, halted: true, unreachable: false, failure: null }) : stage(stageEnv, sharedSession)),
          openSession: open,
          updateJob: gated.updatePipelineJob,
          onStages: (stages: GroupStage[]) => { for (const { id, attempt } of stages) unfinished.set(id, attempt) },
          onFinished: (jobId) => { if (!stopping) unfinished.delete(jobId) },
        })
      } else {
        const jobId = env.SCRAPE_JOB_ID
        if (jobId) unfinished.set(jobId, /^\d+$/.test(env.SCRAPE_ATTEMPT ?? '') ? Number(env.SCRAPE_ATTEMPT) : undefined)
        finished = stage(env).then((result) => {
          // While stopping, a failure was not reported (see `gated`), so only success is final.
          if (jobId && (!stopping || result.code === 0)) unfinished.delete(jobId)
          return result.code
        })
      }
      return finished
    },
    /** Waits a bounded time for the work to end, then releases what did not. */
    async stop(graceMs: number): Promise<void> {
      stopping = true
      await Promise.race([Promise.resolve(finished).catch(() => {}), sleep(graceMs, undefined, { ref: false })])
      // In a group, a stage that completed while stopping is released too; the server refuses that.
      await Promise.all([...unfinished].map(async ([jobId, attempt]) => {
        try {
          await api.releasePipelineJob(jobId, attempt)
        } catch (error) {
          log('WARN', `Releasing a job failed (${errorText(error)}); its lease will lapse`)
        }
      }))
    },
  }
}
