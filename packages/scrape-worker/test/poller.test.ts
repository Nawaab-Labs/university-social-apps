import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPipelinePoller, type PipelinePoller, type PollResult } from '../src/managed/poller.js'

// Only the timers the poller uses are faked; `flush` runs on the real event loop.
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const tick = (ms: number): void => { vi.advanceTimersByTime(ms) }

const workers: PipelinePoller[] = []
function make(poll: () => Promise<PollResult | void>, options?: Parameters<typeof createPipelinePoller>[1]): PipelinePoller {
  const worker = createPipelinePoller(poll, options)
  workers.push(worker)
  return worker
}

/** A promise the test settles by hand. */
function gate(): { wait: Promise<void>; release: () => void } {
  let release: () => void = () => {}
  const wait = new Promise<void>((resolve) => { release = resolve })
  return { wait, release }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})

afterEach(() => {
  for (const worker of workers.splice(0)) worker.stop()
  vi.useRealTimers()
})

describe('pipeline poller', () => {
  it('missing, malformed and revoked configuration retains five-second polling', async () => {
    let calls = 0
    const worker = make(async () => { calls++ }, { intervalMs: 5000 })
    await worker.start()
    for (const reply of [undefined, {}, { pipeline_poll_interval_ms: '1000' }, { pipeline_poll_interval_ms: 0 }]) {
      worker.configure(reply)
      expect(worker.intervalMs).toBe(5000)
      expect(worker.fast).toBe(false)
    }
    tick(1000); await flush()
    expect(calls).toBe(1)
    tick(4000); await flush()
    expect(calls).toBe(2)
    worker.configure({ pipeline_poll_interval_ms: 1000 })
    expect(worker.fast).toBe(true)
    worker.configure({ ok: true })
    expect(worker.intervalMs).toBe(5000)
    worker.wake(); await flush()
    expect(calls).toBe(2)
  })

  it('enabled polling discovers newly queued work on the next one-second tick', async () => {
    let queued = false
    let claimed = false
    const worker = make(async () => { if (queued) claimed = true }, { intervalMs: 5000 })
    await worker.start()
    worker.configure({ pipeline_poll_interval_ms: 1000 })
    queued = true
    tick(999); await flush(); expect(claimed).toBe(false)
    tick(1); await flush(); expect(claimed).toBe(true)
  })

  it('numeric interval hints are clamped and keep completion wakeups enabled', async () => {
    let calls = 0
    const worker = make(async () => { calls++ }, { intervalMs: 5000 })
    await worker.start()
    worker.configure({ pipeline_poll_interval_ms: 2000 })
    expect(worker.intervalMs).toBe(2000)
    expect(worker.fast).toBe(true)
    worker.wake(); await flush()
    expect(calls).toBe(2)
    worker.configure({ pipeline_poll_interval_ms: 750 })
    expect(worker.intervalMs).toBe(1000)
    worker.configure({ pipeline_poll_interval_ms: 9000 })
    expect(worker.intervalMs).toBe(5000)
    expect(worker.fast).toBe(true)
  })

  it('slow claims never overlap and completion wakeups coalesce into one follow-up', async () => {
    let calls = 0
    const first = gate()
    const worker = make(async () => {
      calls++
      if (calls === 1) await first.wait
    }, { intervalMs: 5000 })
    const initial = worker.start()
    worker.configure({ pipeline_poll_interval_ms: 1000 })
    tick(10000); await flush()
    expect(calls).toBe(1)
    worker.wake(); worker.wake(); worker.wake()
    expect(calls).toBe(1)
    first.release(); await initial; await flush()
    expect(calls).toBe(2)
  })

  it('a freed slot wakes the enabled worker without waiting for its timer', async () => {
    let calls = 0
    const worker = make(async () => { calls++ }, { intervalMs: 5000 })
    await worker.start()
    worker.configure({ pipeline_poll_interval_ms: 1000 })
    worker.wake(); await flush()
    expect(calls).toBe(2)
  })

  it('failed polls recover, report to onError, and stopping prevents timers and pending wakeups', async () => {
    let calls = 0
    const errors: unknown[] = []
    const worker = make(async () => { calls++; throw new Error('synthetic claim failure') }, { intervalMs: 5000, onError: (error) => errors.push(error) })
    await worker.start() // failure is contained, not an unhandled rejection
    worker.configure({ pipeline_poll_interval_ms: 1000 })
    tick(1000); await flush()
    expect(calls).toBe(2)
    expect(errors).toHaveLength(2)
    worker.stop(); worker.wake()
    tick(10000); await flush()
    expect(calls).toBe(2)
  })

  it('rollback and shutdown discard a wakeup queued behind a slow claim', async () => {
    for (const stop of [false, true]) {
      let calls = 0
      const slow = gate()
      const worker = make(async () => {
        calls++
        await slow.wait
      })
      const initial = worker.start()
      worker.configure({ pipeline_poll_interval_ms: 1000 })
      worker.wake()
      if (stop) worker.stop()
      else worker.configure({ ok: true })
      slow.release(); await initial; await flush()
      expect(calls).toBe(1)
      worker.stop()
    }
  })

  it('idle claims double the base with jitter, cap delays, and reset on work or wake', async () => {
    let calls = 0
    let idle = true
    const worker = make(async () => { calls++; return { idle } }, { random: () => 0 })
    worker.configure({ pipeline_idle_backoff_max_ms: 15000 })
    await worker.start()
    tick(7999); await flush(); expect(calls).toBe(1)
    tick(1); await flush(); expect(calls).toBe(2) // 10s * .8
    tick(12000); await flush(); expect(calls).toBe(3) // capped 15s * .8
    idle = false
    worker.wake(); await flush(); expect(calls).toBe(4)
    tick(4999); await flush(); expect(calls).toBe(4)
    tick(1); await flush(); expect(calls).toBe(5)
  })

  it('positive jitter stays within the ceiling and fast polling supplies the base', async () => {
    let calls = 0
    const worker = make(async () => { calls++; return { idle: true } }, { random: () => 1 })
    worker.configure({ pipeline_poll_interval_ms: 1000, pipeline_idle_backoff_max_ms: 3000 })
    await worker.start()
    tick(2399); await flush(); expect(calls).toBe(1)
    tick(1); await flush(); expect(calls).toBe(2)
    tick(3000); await flush(); expect(calls).toBe(3)
    worker.configure({}) // rollback restores fixed normal polling
    tick(5000); await flush(); expect(calls).toBe(4)
  })

  it('idle backoff ignores malformed hints and clamps large ceilings to sixty seconds', async () => {
    for (const hint of [undefined, '15000', NaN, Infinity, 0, -1, 5000]) {
      let calls = 0
      const worker = make(async () => { calls++; return { idle: true } })
      worker.configure({ pipeline_idle_backoff_max_ms: hint })
      await worker.start()
      tick(5000); await flush(); expect(calls).toBe(2)
      worker.stop()
    }
    let calls = 0
    const worker = make(async () => { calls++; return { idle: true } }, { intervalMs: 40000, random: () => 1 })
    worker.configure({ pipeline_idle_backoff_max_ms: 999999 })
    await worker.start()
    tick(59999); await flush(); expect(calls).toBe(1)
    tick(1); await flush(); expect(calls).toBe(2)
  })

  it('claimed work resets backoff without a wake and unchanged heartbeats preserve idle delay', async () => {
    let calls = 0
    let idle = true
    const worker = make(async () => { calls++; return { idle } }, { random: () => 0.5 })
    const reply = { pipeline_idle_backoff_max_ms: 15000 }
    worker.configure(reply)
    await worker.start()
    worker.configure(reply)
    idle = false
    tick(9999); await flush(); expect(calls).toBe(1)
    tick(1); await flush(); expect(calls).toBe(2)
    tick(5000); await flush(); expect(calls).toBe(3)
  })

  it('idle completion wakeups coalesce while a claim is in flight', async () => {
    let calls = 0
    const first = gate()
    const worker = make(async () => {
      calls++
      if (calls === 1) await first.wait
      return { idle: true }
    }, { random: () => 0.5 })
    worker.configure({ pipeline_idle_backoff_max_ms: 15000 })
    const initial = worker.start()
    worker.wake(); worker.wake()
    tick(60000); await flush(); expect(calls).toBe(1)
    first.release(); await initial; await flush(); expect(calls).toBe(2)
    // The queued wake starts a new idle streak from the normal five-second base.
    tick(10000); await flush(); expect(calls).toBe(3)
  })

  for (const [mode, interval] of [['normal', 5000], ['fast', 1000]] as const) {
    it(`${mode} polling keeps its base cadence despite nonzero claim duration`, async () => {
      const duration = interval / 2
      let calls = 0
      const worker = make(async () => {
        calls++
        await new Promise((resolve) => setTimeout(resolve, duration))
      })
      if (mode === 'fast') worker.configure({ pipeline_poll_interval_ms: interval })
      const initial = worker.start()
      tick(duration); await initial
      tick(interval - duration - 1); await flush(); expect(calls).toBe(1)
      tick(1); await flush(); expect(calls).toBe(2)
      tick(duration); await flush()
      tick(interval - duration); await flush(); expect(calls).toBe(3)
    })

    it(`${mode} polling skips busy ticks rather than shifting the base cadence`, async () => {
      let calls = 0
      const first = gate()
      const worker = make(async () => {
        calls++
        if (calls === 1) await first.wait
      })
      if (mode === 'fast') worker.configure({ pipeline_poll_interval_ms: interval })
      const initial = worker.start()
      tick(interval + interval / 2); await flush(); expect(calls).toBe(1)
      first.release(); await initial
      tick(interval / 2 - 1); await flush(); expect(calls).toBe(1)
      tick(1); await flush(); expect(calls).toBe(2)
    })
  }

  it('a configured ceiling preserves base cadence while polls claim work', async () => {
    let calls = 0
    const worker = make(async () => {
      calls++
      await new Promise((resolve) => setTimeout(resolve, 2000))
      return { idle: false }
    })
    worker.configure({ pipeline_idle_backoff_max_ms: 15000 })
    const initial = worker.start()
    tick(2000); await initial
    tick(3000); await flush(); expect(calls).toBe(2)
  })
})
