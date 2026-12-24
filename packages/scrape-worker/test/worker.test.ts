import { describe, expect, it } from 'vitest'
import { createExecution } from '../src/managed/execution.js'
import type { SpawnStage } from '../src/managed/spawnStage.js'
import type { PipelineJob, StageSignal } from '../src/managed/types.js'
import { createWorker } from '../src/managed/worker.js'
import { fakeApi } from './helpers.js'

const job = (id: string): PipelineJob => ({ id, kind: 'manual_refresh', usn: '1XX00XX000', dob_dd: '01', dob_mm: '01', dob_yyyy: '2000', second_factor_type: 'mother_mobile', second_factor_value: '0000', attempts: 2 })
const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms))

function harness(queue: PipelineJob[], env: Record<string, string> = {}) {
  const released: [string, number | undefined][] = []
  const stages: { env: Record<string, string | undefined>; signal: (value: StageSignal) => void; exit: (code: number | null) => void; killed: boolean }[] = []
  const logs: string[] = []
  const spawn: SpawnStage = (stageEnv, signal) => {
    let exit!: (code: number | null) => void
    const done = new Promise<number | null>((resolve) => { exit = resolve })
    const stage = { env: stageEnv, signal, exit, killed: false }
    stages.push(stage)
    return { done, kill: async () => { stage.killed = true; exit(null) } }
  }
  let claims = 0
  const api = fakeApi({
    claimPipelineJob: async () => { claims++; return queue.shift() ?? null },
    heartbeat: async () => ({}),
    removeHeartbeat: async () => null,
    postOperationalEvent: async () => null,
    releasePipelineJob: async (id: string, attempt?: number) => { released.push([id, attempt]); return true },
  })
  const worker = createWorker({ env: { PIPELINE_MAX_CONCURRENT: '2', SHUTDOWN_GRACE_MS: '30', POLL_INTERVAL_MS: '20', ...env }, api, spawnStage: spawn, log: (_, message) => logs.push(message) })
  return { worker, stages, released, logs, claims: () => claims }
}

describe('worker', () => {
  it('runs up to the cap, passing the job to the stage', async () => {
    const h = harness([job('a'), job('b'), job('c')])
    h.worker.start()
    await tick()
    expect(h.stages).toHaveLength(2)
    expect(h.stages[0]!.env).toMatchObject({ SCRAPE_JOB_ID: 'a', SCRAPE_ATTEMPT: '2', SCRAPE_KIND: 'manual_refresh' })
    h.stages[0]!.exit(0)
    await tick(60)
    expect(h.stages).toHaveLength(3)
    h.stages[1]!.exit(0)
    h.stages[2]!.exit(0)
    await h.worker.stop()
    expect(h.released).toEqual([])
  })

  it('does not count a stage waiting for a code against the cap', async () => {
    const h = harness([job('a'), job('b'), job('c')])
    h.worker.start()
    await tick()
    h.stages[0]!.signal('awaiting_code')
    await tick(60)
    expect(h.stages).toHaveLength(3)
    for (const stage of h.stages) stage.exit(0)
    await h.worker.stop()
  })

  it('pauses claims when the portal is unreachable', async () => {
    const h = harness([job('a')])
    h.worker.start()
    await tick()
    h.stages[0]!.signal('unreachable')
    h.stages[0]!.exit(1)
    const before = h.claims()
    await tick(80)
    expect(h.claims()).toBe(before)
    await h.worker.stop()
  })

  it('on shutdown stops claiming, waits, kills and releases only what did not finish', async () => {
    const h = harness([job('a'), job('b')])
    h.worker.start()
    await tick()
    const stopping = h.worker.stop()
    h.stages[0]!.exit(0)
    await stopping
    expect(h.stages[1]!.killed).toBe(true)
    expect(h.released).toEqual([['b', 2]])
    const before = h.claims()
    await tick(60)
    expect(h.claims()).toBe(before)
  })
})

describe('one-shot execution', () => {
  it('releases the unfinished job on shutdown and does not fail it', async () => {
    const released: unknown[] = []
    const patches: Record<string, unknown>[] = []
    let failLogin!: (error: Error) => void
    const session = {
      login: () => new Promise<void>((_, reject) => { failLogin = reject }),
      getFeeProfile: async () => ({}),
      close: async () => {},
    }
    const execution = createExecution({
      env: { SCRAPE_KIND: 'private_details', SCRAPE_JOB_ID: 'j', SCRAPE_ATTEMPT: '3', SCRAPE_USN: '1XX00XX000', SCRAPE_DD: '01', SCRAPE_MM: '01', SCRAPE_YYYY: '2000', SCRAPE_SECOND_FACTOR_TYPE: 'mother_mobile', SCRAPE_SECOND_FACTOR_VALUE: '0000', PORTAL_SESSION_REUSE: 'false' },
      api: fakeApi({
        updatePipelineJob: async (_: string, fields: Record<string, unknown>) => { patches.push(fields); return {} },
        releasePipelineJob: async (...args: unknown[]) => { released.push(args); return true },
      }),
      open: (async () => session) as never,
    })
    const running = execution.run()
    await tick()
    const stopping = execution.stop(100)
    failLogin(new Error('Target closed'))
    await Promise.all([running, stopping])
    expect(patches.filter((patch) => patch.status === 'error')).toEqual([])
    expect(released).toEqual([['j', 3]])
  })
})
