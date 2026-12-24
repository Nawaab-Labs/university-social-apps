#!/usr/bin/env node
/**
 * `standalone` (default), `scrape`, `managed`, `metrics` and `chrome`
 * (scrape-worker.md SW-02). The first argument, or `SCRAPE_WORKER_MODE`.
 */
import { CHROME_MISSING, ensureChrome, findChrome, installChrome } from './chrome.js'
import { errorText } from './log.js'
import type { Env } from './managed/credentials.js'

const env: Env = process.env
const say = (line: string): void => { process.stdout.write(`${line}\n`) }

function onSignal(stop: () => Promise<unknown>): void {
  let stopping = false
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      if (stopping) return
      stopping = true
      say(`${signal} received; stopping.`)
      void stop().finally(() => process.exit(0))
    })
  }
}

async function standalone(): Promise<void> {
  const [{ createJobs }, { listScrapers }, { createStandaloneServer }] = await Promise.all([
    import('./standalone/jobs.js'),
    import('./standalone/scrapers.js'),
    import('./standalone/server.js'),
  ])
  if (!(await ensureChrome(env, say))) say(`${CHROME_MISSING}\nMounted scrapers that need no Chrome still work.`)
  const host = env.SCRAPE_WORKER_HOST || '127.0.0.1'
  const port = Number(env.SCRAPE_WORKER_PORT) || 8080
  const jobs = createJobs({ headless: env.SCRAPE_WORKER_HEADLESS !== 'false' })
  const mounted = env.SCRAPERS_DIR ?? '/scrapers'
  const { server, token } = createStandaloneServer({
    host,
    jobs,
    scrapers: () => listScrapers(mounted, say),
    allowedHosts: (env.SCRAPE_WORKER_ALLOWED_HOSTS ?? '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean),
  })
  server.listen(port, host, () => {
    say(`Open http://localhost:${port}/${token ? `#token=${token}` : ''}`)
    if (token) say(`Access token: ${token}`)
  })
  onSignal(async () => {
    jobs.close()
    server.close()
  })
}

async function managed(): Promise<void> {
  const { createWorkerApi } = await import('./managed/api.js')
  // Refuses to start without an identity.
  const api = createWorkerApi({ env })
  if (env.SCRAPE_STAGES || env.SCRAPE_KIND) {
    await ensureChrome(env, say)
    const { createExecution } = await import('./managed/execution.js')
    const execution = createExecution({ env, api })
    let stopped: Promise<void> | undefined
    onSignal(() => (stopped = execution.stop(Number(env.SHUTDOWN_GRACE_MS) || 4000)))
    let code: number
    try {
      code = await execution.run()
    } finally {
      // A stage can end while the releases are still being sent: exiting then would drop them.
      await stopped
    }
    // The library's browser can keep the process alive after the last stage.
    process.exit(code)
  }
  // Claiming without a browser would only use up students' attempts.
  if (!(await ensureChrome(env, say))) throw new Error(CHROME_MISSING)
  const [{ createWorker }, { spawnStage }, { lockSettings }, { rmSync }, path] = await Promise.all([
    import('./managed/worker.js'),
    import('./managed/spawnStage.js'),
    import('./managed/loginLock.js'),
    import('node:fs'),
    import('node:path'),
  ])
  const { dir } = lockSettings(env)
  // Left over from a previous run of this container. Only ever a directory of ours.
  if (path.basename(path.resolve(dir)).startsWith('bu-portal-sessions')) rmSync(dir, { recursive: true, force: true })
  const worker = createWorker({ env, api, spawnStage })
  onSignal(() => worker.stop())
  worker.start()
}

async function metrics(): Promise<void> {
  const [{ createWorkerApi }, { createMetricsServer }] = await Promise.all([import('./managed/api.js'), import('./metrics/server.js')])
  const server = createMetricsServer({ api: createWorkerApi({ env }) })
  const port = Number(env.METRICS_PORT) || 9090
  server.listen(port, env.METRICS_HOST || '0.0.0.0', () => say(`Serving the queue counts on port ${port}.`))
  onSignal(async () => { server.close() })
}

async function main(argv: string[]): Promise<void> {
  const [first, ...rest] = argv
  const mode = first ?? env.SCRAPE_WORKER_MODE ?? 'standalone'
  switch (mode) {
    case 'standalone': return standalone()
    case 'managed': return managed()
    case 'metrics': return metrics()
    case 'scrape': {
      const { runScrapeCli } = await import('./standalone/scrapeCli.js')
      await ensureChrome(env, (line) => process.stderr.write(`${line}\n`))
      process.exitCode = await runScrapeCli(rest, env, { input: process.stdin, output: process.stdout, status: process.stderr })
      return
    }
    case 'chrome':
      if (rest[0] === 'install' && env.CHROME_DOWNLOAD === 'accept') await installChrome({ env, log: say })
      say(findChrome() ? 'Google Chrome is installed.' : CHROME_MISSING)
      return
    default:
      throw new Error(`Unknown mode "${mode}". Use standalone, scrape, managed, metrics or chrome.`)
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error && error.message === CHROME_MISSING ? CHROME_MISSING : errorText(error)}\n`)
  process.exit(1)
})
