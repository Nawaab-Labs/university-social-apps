import { afterAll, describe, expect, it } from 'vitest'
import { createMetricsServer } from '../src/metrics/server.js'

const reply = { queued_ready: 3, running: 2, limit: 4, paused_until: null, desired_workers: 2, usn: 'PRIVATE' }
const servers: ReturnType<typeof createMetricsServer>[] = []
afterAll(() => { for (const server of servers) server.close() })

async function start(getPipelineStats: () => Promise<unknown>) {
  const server = createMetricsServer({ api: { getPipelineStats } })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return async (route: string) => {
    const response = await fetch(base + route)
    return { status: response.status, text: await response.text() }
  }
}

describe('metrics', () => {
  it('passes on the counts and nothing else', async () => {
    const get = await start(async () => reply)
    expect(JSON.parse((await get('/stats')).text)).toEqual({ queued_ready: 3, running: 2, limit: 4, paused_until: null, desired_workers: 2 })
    const text = (await get('/metrics')).text
    expect(text).toContain('scrape_worker_desired_workers 2')
    expect(text).not.toContain('PRIVATE')
    expect((await get('/healthz')).status).toBe(200)
    expect((await get('/readyz')).status).toBe(200)
  })

  it('works against a server without the route, and is not ready when the server is unreachable', async () => {
    const without = await start(async () => null)
    expect((await without('/stats')).status).toBe(503)
    expect((await without('/metrics')).text).toContain('scrape_worker_stats_up 0')
    expect((await without('/readyz')).status).toBe(200)
    const down = await start(async () => { throw new Error('offline') })
    expect((await down('/readyz')).status).toBe(503)
    expect((await down('/healthz')).status).toBe(200)
  })
})
