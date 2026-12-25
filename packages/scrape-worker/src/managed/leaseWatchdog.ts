/**
 * Fires `onExpire` a margin before a job lease lapses, so a stalled stage can
 * report a retryable failure while it still holds the lease. It arms only from
 * a reply carrying `lease_expires_at`; without one it never fires.
 */
import type { JobReply } from './types.js'

export const DEFAULT_MARGIN_MS = 60 * 1000

export interface LeaseWatchdog {
  /** Re-arms from a PATCH reply; ignores replies without a lease expiry. */
  observe(reply: JobReply | null | undefined): void
  stop(): void
  readonly expired: boolean
}

export function createLeaseWatchdog<T = ReturnType<typeof setTimeout>>({
  onExpire,
  marginMs = DEFAULT_MARGIN_MS,
  now = Date.now,
  setTimer = setTimeout as unknown as (fn: () => void, ms: number) => T,
  clearTimer = clearTimeout as unknown as (timer: T) => void,
}: {
  onExpire: () => void
  marginMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => T
  clearTimer?: (timer: T) => void
}): LeaseWatchdog {
  let timer: T | null = null
  let expired = false

  return {
    observe(reply) {
      const expiresAt = reply && reply.lease_expires_at ? Date.parse(reply.lease_expires_at) : NaN
      if (Number.isNaN(expiresAt) || expired) return
      if (timer) clearTimer(timer)
      timer = setTimer(() => {
        timer = null
        expired = true
        onExpire()
      }, Math.max(0, expiresAt - marginMs - now()))
      // Never the reason the process stays alive.
      const unref = (timer as { unref?: unknown } | null)?.unref
      if (typeof unref === 'function') unref.call(timer)
    },
    stop() {
      if (timer) clearTimer(timer)
      timer = null
    },
    get expired() {
      return expired
    },
  }
}
