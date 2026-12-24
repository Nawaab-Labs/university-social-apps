/**
 * The queue's counts, for an in-cluster autoscaler (scrape-worker.md SW-06).
 * Only these five numbers and times are passed on.
 */
import { createServer, type ServerResponse } from 'node:http'
import type { WorkerApi } from '../managed/api.js'

const CACHE_MS = 5000
const STALE_MS = 60_000

export interface Counts {
  queued_ready: number
  running: number
  limit: number
  paused_until: string | null
  desired_workers: number
}

/** Null when the reply lacks a count. */
export function counts(reply: unknown): Counts | null {
  const source = (reply ?? {}) as Record<string, unknown>
  const number = (key: string): number | null => (Number.isFinite(source[key]) ? (source[key] as number) : null)
  const [queued, running, limit, desired] = [number('queued_ready'), number('running'), number('limit'), number('desired_workers')]
  if (queued === null || running === null || limit === null || desired === null) return null
  const paused = typeof source.paused_until === 'string' && !Number.isNaN(Date.parse(source.paused_until)) ? source.paused_until : null
  return { queued_ready: queued, running, limit, paused_until: paused, desired_workers: desired }
}

export function createMetricsServer({ api, now = Date.now }: { api: Pick<WorkerApi, 'getPipelineStats'>; now?: () => number }) {
  let last: { value: Counts | null; at: number } | null = null
  let answeredAt = 0
  let pending: Promise<Counts | null> | null = null

  function read(): Promise<Counts | null> {
    if (last && now() - last.at < CACHE_MS) return Promise.resolve(last.value)
    pending ??= (async () => {
      let value: Counts | null = null
      try {
        value = counts(await api.getPipelineStats())
        answeredAt = now()
      } catch { /* reported as unavailable */ }
      last = { value, at: now() }
      pending = null
      return value
    })()
    return pending
  }

  const send = (response: ServerResponse, status: number, body: string, type = 'application/json'): void => {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    response.end(body)
  }

  return createServer((request, response) => {
    void (async () => {
      const path = (request.url ?? '/').split('?')[0]
      if (request.method !== 'GET') return send(response, 405, '{"error":"method_not_allowed"}')
      if (path === '/healthz') return send(response, 200, '{"ok":true}')
      if (path === '/readyz') {
        await read()
        const ready = answeredAt > 0 && now() - answeredAt < STALE_MS
        return send(response, ready ? 200 : 503, JSON.stringify({ ok: ready }))
      }
      if (path === '/stats') {
        const value = await read()
        return value ? send(response, 200, JSON.stringify(value)) : send(response, 503, '{"error":"stats_unavailable"}')
      }
      if (path === '/metrics') {
        const value = await read()
        const gauges: [string, number][] = [['stats_up', value ? 1 : 0]]
        if (value) {
          gauges.push(
            ['queued_ready', value.queued_ready],
            ['running', value.running],
            ['limit', value.limit],
            ['desired_workers', value.desired_workers],
            ['paused_until_seconds', value.paused_until ? Date.parse(value.paused_until) / 1000 : 0],
          )
        }
        const text = gauges.map(([name, number]) => `# TYPE scrape_worker_${name} gauge\nscrape_worker_${name} ${number}\n`).join('')
        return send(response, 200, text, 'text/plain; version=0.0.4')
      }
      return send(response, 404, '{"error":"not_found"}')
    })().catch(() => send(response, 500, '{"error":"failed"}'))
  })
}
