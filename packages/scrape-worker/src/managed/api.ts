/**
 * HTTP client for the server's `/api/worker/*` endpoints. The server owns the
 * data; this process holds only its own identity.
 */
import { createCredentials, type Credentials, type Env } from './credentials.js'
import type { JobReply, PipelineJob } from './types.js'

export class ApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
    this.name = 'ApiError'
  }
}

type Body = Record<string, unknown>
/** Server replies are read field by field by their callers. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Reply = any

export function createWorkerApi({ env, fetchImpl = fetch, credentials = createCredentials(env, { fetchImpl }) }: {
  env: Env
  fetchImpl?: typeof fetch
  credentials?: Credentials
}) {
  const base = (env.WORKER_API_BASE ?? '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//.test(base)) throw new Error('WORKER_API_BASE must be the server origin, for example https://example.org.')
  const timeoutMs = Number(env.WORKER_API_TIMEOUT_MS) > 0 ? Number(env.WORKER_API_TIMEOUT_MS) : 30_000

  async function send(method: string, route: string, { body, raw, timeout = timeoutMs, prefix = '/api/worker' }: { body?: Body; raw?: Buffer; timeout?: number; prefix?: string } = {}): Promise<Reply> {
    // Routes carry student identifiers in their query or path: name the route without them.
    const label = `${method} ${route.split('?')[0]!.replace(/\/(jobs|challenges)\/[^/]+/, '/$1/:id')}`
    const type: Record<string, string> = raw ? { 'Content-Type': 'application/octet-stream' } : body ? { 'Content-Type': 'application/json' } : {}
    let response: Response
    try {
      response = await fetchImpl(`${base}${prefix}${route}`, {
        method,
        headers: await credentials.headers(type),
        ...(raw ? { body: new Uint8Array(raw) } : body ? { body: JSON.stringify(body) } : {}),
        // A redirect would carry the Access headers elsewhere.
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      })
    } catch (error) {
      if ((error as Error).name === 'TimeoutError') throw new ApiError(`worker API ${label} timed out after ${timeout} ms`)
      throw new ApiError(`worker API ${label} could not be sent (${(error as Error).name})`)
    }
    if (response.status === 401) credentials.invalidate()
    if (response.status === 204) return null
    if (!response.ok) {
      // Only an upper-case error code is repeated: a reply body may echo what was sent.
      const reply = (await response.json().catch(() => null)) as { code?: unknown } | null
      const code = typeof reply?.code === 'string' && /^[A-Z_]{1,64}$/.test(reply.code) ? ` ${reply.code}` : ''
      throw new ApiError(`worker API ${label} failed (HTTP ${response.status}${code})`, response.status)
    }
    return response.json()
  }

  const id = encodeURIComponent
  return {
    claimPipelineJob: async (workerId: string): Promise<PipelineJob | null> =>
      (await send('POST', '/pipeline/jobs/claim', { body: { worker_id: workerId } }))?.job ?? null,
    updatePipelineJob: (jobId: string, fields: Body): Promise<JobReply | null> => send('PATCH', `/pipeline/jobs/${id(jobId)}`, { body: fields }),
    /**
     * Gives a job back to the queue, refunding the attempt (SW-05). False when
     * the server does not offer it (404) or no longer counts this run as the
     * holder (409): the lease then lapses, or the job is already elsewhere.
     */
    releasePipelineJob: async (jobId: string, attempt: number | undefined): Promise<boolean> => {
      try {
        return (await send('POST', `/pipeline/jobs/${id(jobId)}/release`, { body: { attempt }, timeout: Math.min(timeoutMs, 5000) })) !== null
      } catch (error) {
        const status = (error as ApiError).status
        if (status === 404 || status === 409) return false
        throw error
      }
    },
    /** Null when the server does not offer shared limits. */
    getPipelineStats: async (): Promise<Reply> => {
      try {
        return await send('GET', '/pipeline/stats')
      } catch (error) {
        if ((error as ApiError).status === 404) return null
        throw error
      }
    },
    verifyPipelineEmail: (jobId: string, portalEmail: string): Promise<Reply> => send('POST', `/pipeline/jobs/${id(jobId)}/verify-email`, { body: { portal_email: portalEmail } }),
    createSecurityCodeChallenge: (body: Body): Promise<Reply> => send('POST', '/portal-security-code/challenges', { body }),
    getSecurityCodeChallenge: (challengeId: string): Promise<Reply> => send('GET', `/portal-security-code/challenges/${id(challengeId)}`),
    postSecurityCodeOutcome: (challengeId: string, outcome: string): Promise<Reply> => send('POST', `/portal-security-code/challenges/${id(challengeId)}/outcome`, { body: { outcome } }),
    heartbeat: (workerId: string, hostStats: Body | null, commit: string): Promise<Reply> =>
      send('POST', '/heartbeat', { body: { worker_id: workerId, ...(hostStats ? { host_stats: hostStats } : {}), commit, pipeline_fast_poll: true } }),
    removeHeartbeat: (workerId: string): Promise<Reply> => send('DELETE', `/heartbeat?worker_id=${id(workerId)}`, { timeout: Math.min(timeoutMs, 3000) }),
    postResults: (payload: Body): Promise<Reply> => send('POST', '/results', { body: payload }),
    postResultsBatch: (payload: Body): Promise<Reply> => send('POST', '/results/batch', { body: payload, timeout: 2 * timeoutMs }),
    getTimetableMeta: (usn: string): Promise<Reply> => send('GET', `/timetable?usn=${id(usn)}`),
    postTimetable: (payload: Body): Promise<Reply> => send('POST', '/timetable', { body: payload }),
    getCoeMeta: (usn: string): Promise<Reply> => send('GET', `/coe?usn=${id(usn)}`),
    postCoe: (payload: Body): Promise<Reply> => send('POST', '/coe', { body: payload }),
    postCoeNone: (usn: string): Promise<Reply> => send('POST', '/coe', { body: { usn, no_coe: true } }),
    getAcademicHistoryMeta: (usn: string): Promise<Reply> => send('GET', `/academic-history?usn=${id(usn)}`),
    postAcademicHistory: (payload: Body): Promise<Reply> => send('POST', '/academic-history', { body: payload }),
    postMugshot: (usn: string, image: Buffer): Promise<Reply> => send('POST', `/mugshot?usn=${id(usn)}`, { raw: image }),
    postOperationalEvent: (event: Body): Promise<Reply> => send('POST', '/worker-events', { prefix: '/api', body: { ...event, execution_source: 'local_proxmox' } }),
  }
}

export type WorkerApi = ReturnType<typeof createWorkerApi>
