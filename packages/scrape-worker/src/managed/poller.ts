/**
 * One claim loop at a time. Server hints enable fast polling and idle backoff
 * (scraper-pipeline.md "Scheduled sweep").
 */

export interface PollResult { idle?: boolean | undefined }

/** The hints a server reply may carry; anything else in the reply is ignored. */
export interface PollHints {
  pipeline_poll_interval_ms?: unknown
  pipeline_idle_backoff_max_ms?: unknown
  [key: string]: unknown
}

export interface PipelinePoller {
  readonly fast: boolean
  readonly intervalMs: number
  start(): Promise<void> | undefined
  configure(reply: PollHints | null | undefined): void
  wake(): void
  stop(): void
}

export function createPipelinePoller(
  poll: () => Promise<PollResult | void>,
  { intervalMs = 5000, onError = () => {}, random = Math.random }: {
    intervalMs?: number
    onError?: (error: unknown) => void
    random?: () => number
  } = {},
): PipelinePoller {
  const normalInterval = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 5000
  let interval = normalInterval
  let fast = false
  let ceiling = 0
  let idleDelay = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = true
  let inFlight = false
  let wakePending = false
  let resetVersion = 0
  let backingOff = false

  function reset(): void { idleDelay = 0; resetVersion++ }
  function clearTimer(): void {
    if (timer !== null) {
      if (backingOff) clearTimeout(timer)
      else clearInterval(timer)
    }
    timer = null
  }

  // Preserve the original start-to-start cadence and skip busy ticks at base.
  function armBase(): void {
    clearTimer()
    backingOff = false
    if (!stopped) timer = setInterval(() => { void request() }, interval)
  }

  function armBackoff(): void {
    clearTimer()
    backingOff = true
    const delay = Math.min(ceiling, idleDelay * (0.8 + random() * 0.4))
    timer = setTimeout(() => {
      timer = null
      armBase()
      void request()
    }, Math.round(delay))
  }

  async function request(wake = false): Promise<void> {
    if (stopped) return
    if (inFlight) {
      if (wake) wakePending = true
      return
    }
    inFlight = true
    const version = resetVersion
    try {
      const result = (await poll()) as PollResult | undefined
      if (version === resetVersion) {
        idleDelay = ceiling && result?.idle === true ? Math.min(ceiling, (idleDelay || interval) * 2) : 0
      }
    } catch (err) {
      idleDelay = 0
      onError(err)
    } finally {
      inFlight = false
      if (wakePending && !stopped) {
        wakePending = false
        void request()
      } else if (!stopped && idleDelay) {
        armBackoff()
      }
    }
  }

  return {
    get fast() { return fast },
    get intervalMs() { return interval },
    start() {
      if (!stopped) return undefined
      stopped = false
      armBase()
      return request()
    },
    configure(reply) {
      const hint = reply?.pipeline_poll_interval_ms
      fast = typeof hint === 'number' && Number.isFinite(hint) && hint > 0
      const next = fast ? Math.max(1000, Math.min(normalInterval, hint as number)) : normalInterval
      const backoff = reply?.pipeline_idle_backoff_max_ms
      const bounded = typeof backoff === 'number' && Number.isFinite(backoff) ? Math.min(60000, backoff) : 0
      const nextCeiling = bounded > next ? bounded : 0
      if (!fast && !nextCeiling) wakePending = false
      if (next === interval && nextCeiling === ceiling) return
      interval = next
      ceiling = nextCeiling
      reset()
      if (!stopped) armBase()
    },
    wake() {
      if (!fast && !ceiling) return
      reset()
      if (!stopped && backingOff) armBase()
      void request(true)
    },
    stop() {
      stopped = true
      wakePending = false
      reset()
      clearTimer()
    },
  }
}
