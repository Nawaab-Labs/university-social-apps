/**
 * One stage in its own process, started by worker.ts. The job, credentials
 * included, arrives over the IPC channel rather than the process environment.
 */
import { createWorkerApi } from './api.js'
import type { Env } from './credentials.js'
import { createWithPortalSession } from './portalSession.js'
import { runPipelineStage } from './runStage.js'
import type { StageSignal } from './types.js'

process.once('message', (message: { env: Env }) => {
  const env: Env = { ...process.env, ...message.env }
  const emit = (signal: StageSignal): void => { process.send?.({ signal }) }
  void runPipelineStage({ env, api: createWorkerApi({ env }), withPortalSession: createWithPortalSession({ env, emit }), emit })
    .then((result) => result.code, () => 1)
    .then((code) => process.exit(code))
})
// A worker that has gone cannot release or follow this job: stop.
process.on('disconnect', () => process.exit(1))
