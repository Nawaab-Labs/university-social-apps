import type { Session } from 'msrit-scraper'
import type { WorkerApi } from '../src/managed/api.js'
import type { WithPortalSession } from '../src/managed/stages/shared.js'

/** A portal session factory whose session is the given partial fake. */
export function fakePortal(session: object, onOpen?: () => void): WithPortalSession {
  return async (_opts, fn) => {
    onOpen?.()
    return { rateLimited: false, result: await fn(session as unknown as Session) }
  }
}

/** A worker API with only the given methods. */
export function fakeApi(methods: object): WorkerApi {
  return methods as unknown as WorkerApi
}

export const DOB = { dd: '01', mm: '01', yyyy: '2000' }
export const SECOND_FACTOR = { type: 'mother_mobile', value: '0000' }
