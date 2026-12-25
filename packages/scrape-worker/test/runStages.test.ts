import { describe, expect, it } from 'vitest'
import { PORTAL_UNREACHABLE_MESSAGE, SECURITY_CODE_MESSAGES } from '../src/managed/messages.js'
import type { StageResult } from '../src/managed/runStage.js'
import { readStages, runStages, type GroupStage, type RunStagesOptions } from '../src/managed/runStages.js'
import type { Env } from '../src/managed/credentials.js'

const stages: GroupStage[] = ['initial_academics', 'timetable', 'private_details'].map((kind, i) => ({ id: `FIXTURE::${kind}`, kind, attempt: i + 1 }))
const env: Env = {
  SCRAPE_STAGES: JSON.stringify([...stages].reverse()),
  SCRAPE_USN: 'FIXTURE',
  SCRAPE_DD: '01',
  SCRAPE_MM: '01',
  SCRAPE_YYYY: '2000',
  SCRAPE_SECOND_FACTOR_TYPE: 'father_mobile',
  SCRAPE_SECOND_FACTOR_VALUE: '1234',
}

const result = (fields: Partial<StageResult> = {}): StageResult => ({ code: 0, unreachable: false, failure: null, ...fields })
const quietLog = (): void => {}
const openSession = async () => ({ async close() {} })

function run(overrides: Partial<RunStagesOptions> & { runStage?: RunStagesOptions['runStage'] }): Promise<number> {
  return runStages({
    env,
    openSession,
    updateJob: async () => undefined,
    runStage: async () => result(),
    log: quietLog,
    ...overrides,
  })
}

describe('runStages', () => {
  it('one shared session opens and closes once; stages run sequentially in academics, timetable, details order', async () => {
    const calls: string[][] = []
    let opened = 0
    let closed = 0
    let active = 0
    const session = { async close() { closed++ } }
    const code = await run({
      openSession: async (opts) => {
        opened++
        expect(opts.dob).toEqual({ dd: '01', mm: '01', yyyy: '2000' })
        expect(opts.secondFactor).toEqual({ type: 'father_mobile', value: '1234' })
        return session
      },
      runStage: async ({ env: stageEnv, sharedSession }) => {
        expect(sharedSession).toBe(session)
        expect(active++).toBe(0)
        await new Promise((resolve) => setImmediate(resolve))
        calls.push([stageEnv.SCRAPE_JOB_ID as string, stageEnv.SCRAPE_KIND as string, stageEnv.SCRAPE_ATTEMPT as string])
        expect(stageEnv.SCRAPE_FORCE_REFRESH).toBe('false')
        active--
        return result()
      },
    })
    expect(code).toBe(0)
    expect(calls).toEqual(stages.map((stage) => [stage.id, stage.kind, String(stage.attempt)]))
    expect([opened, closed]).toEqual([1, 1])
  })

  it('portal unreachable stops the group and reports every remaining stage as an outage, with its attempt', async () => {
    const calls: unknown[] = []
    const reports: unknown[] = []
    const code = await run({
      runStage: async ({ env: stageEnv }) => {
        calls.push(stageEnv.SCRAPE_KIND)
        return result({ code: 1, unreachable: true })
      },
      updateJob: async (...args) => { reports.push(args) },
    })
    expect(code).toBe(1)
    expect(calls).toEqual(['initial_academics'])
    expect(reports).toEqual(stages.slice(1).map((stage) => [stage.id, {
      status: 'error', message: PORTAL_UNREACHABLE_MESSAGE, retryable: true, portal_unreachable: true, attempt: stage.attempt,
    }]))
  })

  for (const message of Object.values(SECURITY_CODE_MESSAGES)) {
    it(`security-code exit stops and reports the exact non-retryable failure: ${message}`, async () => {
      const failure = { status: 'error' as const, message, retryable: false }
      let calls = 0
      const reports: unknown[] = []
      const code = await run({
        runStage: async () => { calls++; return result({ code: 4, failure }) },
        updateJob: async (...args) => { reports.push(args) },
      })
      expect(code).toBe(4)
      expect(calls).toBe(1)
      expect(reports).toEqual(stages.slice(1).map((stage) => [stage.id, { ...failure, attempt: stage.attempt }]))
    })
  }

  it('a security-code exit without its failure report throws and leaves the remaining leases for reclaim', async () => {
    let closed = 0
    await expect(run({
      openSession: async () => ({ async close() { closed++ } }),
      runStage: async () => result({ code: 4 }),
      updateJob: async () => { throw new Error('must not report') },
    })).rejects.toThrow(/without its failure report/)
    expect(closed).toBe(1)
  })

  it('ordinary failures continue; lease lost stops without reporting unstarted jobs', async () => {
    for (const failedCode of [1, 3]) {
      let calls = 0
      let closed = 0
      const code = await run({
        openSession: async () => ({ async close() { closed++ } }),
        runStage: async () => result({ code: calls++ === 1 ? failedCode : 0 }),
        updateJob: async () => { throw new Error('must leave remaining leases for reclaim') },
      })
      expect(code).toBe(failedCode)
      expect(calls).toBe(failedCode === 3 ? 2 : 3)
      expect(closed).toBe(1)
    }
  })

  it('a failed leftover report does not prevent reporting the others', async () => {
    let calls = 0
    let errors = 0
    const code = await run({
      runStage: async () => result({ code: 1, unreachable: true, failure: { status: 'error', message: 'x', retryable: true } }),
      updateJob: async () => { if (++calls === 1) throw new Error('offline') },
      onReportError: () => { errors++ },
    })
    expect(code).toBe(1)
    expect(calls).toBe(2)
    expect(errors).toBe(1)
  })

  it('a failed leftover report is logged when no onReportError is given', async () => {
    const lines: string[] = []
    await run({
      runStage: async () => result({ code: 1, unreachable: true, failure: { status: 'error', message: 'x', retryable: true } }),
      updateJob: async () => { throw new Error('offline') },
      log: (level, message) => { lines.push(`${level} ${message}`) },
    })
    expect(lines.filter((line) => line.startsWith('WARN Could not report'))).toHaveLength(2)
  })

  it('invalid stage lists and missing credentials fail before opening a session', async () => {
    for (const overrides of [
      { SCRAPE_STAGES: '[]' },
      { SCRAPE_STAGES: 'not json' },
      { SCRAPE_STAGES: JSON.stringify([{ ...stages[0], kind: 'manual_refresh' }]) },
      { SCRAPE_STAGES: JSON.stringify([stages[0], stages[0]]) },
      { SCRAPE_DD: '' },
    ]) {
      let opened = 0
      await expect(run({
        env: { ...env, ...overrides },
        openSession: async () => { opened++; return { async close() {} } },
        runStage: async () => { throw new Error('must not launch') },
      })).rejects.toThrow()
      expect(opened).toBe(0)
    }
  })

  it('an unparseable stage list does not echo its text', () => {
    expect(() => readStages({ ...env, SCRAPE_STAGES: '{"id":"FIXTURE::x" oops' })).toThrow(/^SCRAPE_STAGES is not valid JSON$/)
  })
})

describe('runStages callbacks', () => {
  it('onStages gets the initial stages, onFinished each stage that completed', async () => {
    const seen: GroupStage[][] = []
    const finished: string[] = []
    await run({ onStages: (list) => seen.push(list), onFinished: (id) => finished.push(id) })
    expect(seen).toEqual([stages])
    expect(finished).toEqual(stages.map((stage) => stage.id))
  })

  it('onFinished covers a stage that reported its own failure and one that lost its lease, not a bare failure', async () => {
    const failure = { status: 'error' as const, message: 'x', retryable: true }
    for (const [outcome, expected] of [
      [result({ code: 1, failure }), true],
      [result({ code: 3, halted: true }), true],
      [result({ code: 3, failure }), true],
      [result({ code: 1 }), false],
    ] as const) {
      const finished: string[] = []
      await run({ runStage: async () => outcome, onFinished: (id) => finished.push(id) })
      expect(finished.includes(stages[0]!.id)).toBe(expected)
    }
  })

  it('onFinished also gets every remaining stage whose failure report succeeded', async () => {
    const finished: string[] = []
    let calls = 0
    await run({
      runStage: async () => result({ code: 1, unreachable: true, failure: { status: 'error', message: 'x', retryable: true } }),
      updateJob: async () => { if (++calls === 1) throw new Error('offline') },
      onReportError: () => {},
      onFinished: (id) => finished.push(id),
    })
    expect(finished).toEqual([stages[0]!.id, stages[2]!.id])
  })
})

// Single execution: one execution, one login: bootstrap, then the stages the server hands back.
const singleEnv: Env = {
  ...env,
  SCRAPE_SINGLE_EXECUTION: 'true',
  SCRAPE_EMAIL_VERIFICATION_REQUIRED: 'true',
  SCRAPE_STAGES: JSON.stringify([{ id: 'FIXTURE::bootstrap', kind: 'bootstrap', attempt: 2 }]),
}

describe('runStages, single execution', () => {
  it('bootstrap then the returned first-load stages share one session and one login', async () => {
    const calls: string[][] = []
    const seen: GroupStage[][] = []
    const finished: string[] = []
    let opened = 0
    let closed = 0
    const session = { async close() { closed++ } }
    const code = await run({
      env: singleEnv,
      openSession: async () => { opened++; return session },
      runStage: async ({ env: stageEnv, sharedSession }) => {
        expect(sharedSession).toBe(session)
        calls.push([stageEnv.SCRAPE_KIND, stageEnv.SCRAPE_JOB_ID, stageEnv.SCRAPE_ATTEMPT, stageEnv.SCRAPE_EMAIL_VERIFICATION_REQUIRED] as string[])
        return stageEnv.SCRAPE_KIND === 'bootstrap' ? result({ firstLoadJobs: [...stages].reverse() }) : result()
      },
      onStages: (list) => seen.push(list),
      onFinished: (id) => finished.push(id),
    })
    expect(code).toBe(0)
    expect(calls).toEqual([
      ['bootstrap', 'FIXTURE::bootstrap', '2', 'true'],
      ...stages.map((s) => [s.kind, s.id, String(s.attempt), 'false']),
    ])
    expect([opened, closed]).toEqual([1, 1])
    expect(seen).toEqual([[{ id: 'FIXTURE::bootstrap', kind: 'bootstrap', attempt: 2 }], stages])
    expect(finished).toEqual(['FIXTURE::bootstrap', ...stages.map((s) => s.id)])
  })

  it('a bootstrap failure runs nothing else and reports its exit code as before', async () => {
    const calls: unknown[] = []
    const code = await run({
      env: singleEnv,
      runStage: async ({ env: stageEnv }) => {
        calls.push(stageEnv.SCRAPE_KIND)
        return result({ code: 1, failure: { status: 'error', message: 'x', retryable: true } })
      },
    })
    expect(code).toBe(1)
    expect(calls).toEqual(['bootstrap'])
    for (const exit of [3, 4]) {
      expect(await run({
        env: singleEnv,
        runStage: async () => result({ code: exit, halted: exit === 3, failure: { status: 'error', message: 'y', retryable: false } }),
      })).toBe(exit)
    }
  })

  it('invalid returned stages are ignored and bootstrap still succeeds', async () => {
    const calls: unknown[] = []
    const lines: string[] = []
    const code = await run({
      env: singleEnv,
      runStage: async ({ env: stageEnv }) => {
        calls.push(stageEnv.SCRAPE_KIND)
        return result({ firstLoadJobs: [{ id: 'OTHER::timetable', kind: 'timetable', attempt: 1 }] })
      },
      log: (level, message) => { lines.push(`${level} ${message}`) },
    })
    expect(code).toBe(0)
    expect(calls).toEqual(['bootstrap'])
    expect(lines.some((line) => line.startsWith('ERROR The server returned invalid first-load stages'))).toBe(true)
  })

  it('the stage list must be exactly one bootstrap stage', () => {
    expect(() => readStages({ ...singleEnv, SCRAPE_STAGES: JSON.stringify(stages) })).toThrow()
    expect(() => readStages({ ...env, SCRAPE_STAGES: JSON.stringify([{ id: 'FIXTURE::bootstrap', kind: 'bootstrap', attempt: 1 }]) })).toThrow()
    expect(readStages(singleEnv)).toEqual([{ id: 'FIXTURE::bootstrap', kind: 'bootstrap', attempt: 2 }])
  })
})
