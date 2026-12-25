/**
 * One scrape at a time with a small queue. Details, codes and results live in
 * memory only; details are dropped when the run starts.
 */
import { randomBytes } from 'node:crypto'
import { runScraper, type CodeRequest, type RunOptions, type RunOutcome } from '@university-social/scraper-host'
import type { Scraper } from './scrapers.js'

export const MAX_QUEUED = 3
export const MAX_KEPT = 10
export const RESULT_TTL_MS = 30 * 60_000

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed'

export interface Job {
  id: string
  scraper: string
  status: JobStatus
  stage?: string
  progress?: { done: number; total: number }
  code?: CodeRequest
  reason?: string
  result?: unknown
}

interface Internal {
  job: Job
  scraper: Scraper
  credentials: Record<string, string> | null
  abort: AbortController
  answer: ((code: string) => void) | null
  expiry?: NodeJS.Timeout
}

export type Run = (options: RunOptions) => Promise<RunOutcome>

export function createJobs({ run = runScraper, headless = true }: { run?: Run; headless?: boolean } = {}) {
  const jobs = new Map<string, Internal>()
  let active: Internal | null = null

  const forget = (id: string): void => {
    const entry = jobs.get(id)
    if (!entry) return
    clearTimeout(entry.expiry)
    entry.credentials = null
    entry.abort.abort()
    jobs.delete(id)
  }

  const settle = (entry: Internal): void => {
    delete entry.job.code
    delete entry.job.progress
    entry.answer = null
    entry.expiry = setTimeout(() => forget(entry.job.id), RESULT_TTL_MS)
    entry.expiry.unref()
  }

  async function next(): Promise<void> {
    if (active) return
    const entry = [...jobs.values()].find((candidate) => candidate.job.status === 'queued')
    if (!entry) return
    active = entry
    const credentials = entry.credentials ?? {}
    entry.credentials = null
    entry.job.status = 'running'
    try {
      const outcome = await run({
        manifestDir: entry.scraper.dir,
        credentials,
        headless,
        signal: entry.abort.signal,
        onStage: (stage) => { entry.job.stage = stage },
        onProgress: ({ done, total }) => { entry.job.progress = { done, total } },
        onCodeRequest: (request, signal) =>
          new Promise<string>((resolve, reject) => {
            entry.job.code = request
            entry.answer = (code) => {
              entry.answer = null
              delete entry.job.code
              resolve(code)
            }
            signal.addEventListener('abort', () => reject(new Error('No longer wanted.')), { once: true })
          }),
      })
      if (outcome.status === 'completed') {
        entry.job.status = 'completed'
        entry.job.result = outcome.result
      } else {
        entry.job.status = 'failed'
        entry.job.reason = outcome.reason
      }
    } catch {
      entry.job.status = 'failed'
      entry.job.reason = 'could_not_start'
    } finally {
      settle(entry)
      active = null
      void next()
    }
  }

  return {
    /** Null when the queue is full. Throws `TypeError` for a missing detail, naming its key. */
    add(scraper: Scraper, values: Record<string, unknown>): Job | null {
      const credentials: Record<string, string> = {}
      for (const { key } of scraper.manifest.credentials) {
        const value = Object.hasOwn(values, key) ? values[key] : undefined
        if (typeof value !== 'string' || value === '' || value.length > 200) throw new TypeError(`The detail "${key}" is missing or too long.`)
        credentials[key] = value
      }
      const waiting = [...jobs.values()].filter((entry) => entry.job.status === 'queued').length
      if (active && waiting >= MAX_QUEUED) return null
      // Finished runs beyond the few kept go first.
      const finished = [...jobs.values()].filter((entry) => entry.job.status === 'completed' || entry.job.status === 'failed')
      for (const entry of finished.slice(0, Math.max(0, finished.length - MAX_KEPT + 1))) forget(entry.job.id)
      const job: Job = { id: randomBytes(16).toString('hex'), scraper: scraper.key, status: 'queued' }
      jobs.set(job.id, { job, scraper, credentials, abort: new AbortController(), answer: null })
      void next()
      return job
    },
    get: (id: string): Job | undefined => jobs.get(id)?.job,
    /** False when the run is not waiting for a code. */
    answer(id: string, code: string): boolean {
      const entry = jobs.get(id)
      if (!entry?.answer) return false
      entry.answer(code)
      return true
    },
    /** Cancels the run and forgets what it read. */
    remove: forget,
    close(): void {
      for (const id of [...jobs.keys()]) forget(id)
    },
  }
}
export type Jobs = ReturnType<typeof createJobs>
