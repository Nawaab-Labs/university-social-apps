import { describe, expect, test } from 'vitest'
import { createLeaseWatchdog } from '../src/managed/leaseWatchdog.js'

function fakeClock(start = Date.parse('2026-10-08T07:00:00.000Z')) {
  let nowMs = start
  const timers = new Map<number, { fn: () => void; at: number }>()
  let nextId = 1
  return {
    now: () => nowMs,
    setTimer(fn: () => void, delay: number) {
      const id = nextId++
      timers.set(id, { fn, at: nowMs + delay })
      return id
    },
    clearTimer(id: number) {
      timers.delete(id)
    },
    advance(ms: number) {
      nowMs += ms
      for (const [id, t] of [...timers]) {
        if (t.at <= nowMs) {
          timers.delete(id)
          t.fn()
        }
      }
    },
    pending: () => timers.size,
  }
}

const iso = (ms: number) => new Date(ms).toISOString()

describe('createLeaseWatchdog', () => {
  test('never arms without a lease expiry, so a server with the flag off changes nothing', () => {
    const clock = fakeClock()
    let fired = 0
    const dog = createLeaseWatchdog({ onExpire: () => fired++, ...clock })
    dog.observe({ ok: true })
    dog.observe(null)
    clock.advance(60 * 60 * 1000)
    expect(fired).toBe(0)
    expect(clock.pending()).toBe(0)
  })

  test('fires a margin before the lease lapses', () => {
    const clock = fakeClock()
    let fired = 0
    const dog = createLeaseWatchdog({ onExpire: () => fired++, marginMs: 60_000, ...clock })
    dog.observe({ ok: true, lease_expires_at: iso(clock.now() + 5 * 60_000) })
    clock.advance(4 * 60_000 - 1)
    expect(fired).toBe(0)
    clock.advance(1)
    expect(fired).toBe(1)
    expect(dog.expired).toBe(true)
  })

  test('each renewal pushes the deadline out, so a stage that keeps reporting runs as long as it needs', () => {
    const clock = fakeClock()
    let fired = 0
    const dog = createLeaseWatchdog({ onExpire: () => fired++, marginMs: 60_000, ...clock })
    for (let i = 0; i < 6; i++) {
      dog.observe({ ok: true, lease_expires_at: iso(clock.now() + 5 * 60_000) })
      clock.advance(3 * 60_000)
    }
    expect(fired).toBe(0) // 18 minutes in, still renewing
    clock.advance(60_000)
    expect(fired).toBe(1)
  })

  test('stop() disarms it once the stage is done', () => {
    const clock = fakeClock()
    let fired = 0
    const dog = createLeaseWatchdog({ onExpire: () => fired++, ...clock })
    dog.observe({ ok: true, lease_expires_at: iso(clock.now() + 5 * 60_000) })
    dog.stop()
    clock.advance(10 * 60_000)
    expect(fired).toBe(0)
  })

  test('a reply after expiry does not re-arm it', () => {
    const clock = fakeClock()
    let fired = 0
    const dog = createLeaseWatchdog({ onExpire: () => fired++, marginMs: 0, ...clock })
    dog.observe({ ok: true, lease_expires_at: iso(clock.now() + 1000) })
    clock.advance(1000)
    dog.observe({ ok: true, lease_expires_at: iso(clock.now() + 1000) })
    clock.advance(5000)
    expect(fired).toBe(1)
  })
})
