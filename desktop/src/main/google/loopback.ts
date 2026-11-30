import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * The loopback address Google sends the browser back to after sign-in
 * (`http://127.0.0.1:<random port>/callback`, DS-04).
 *
 * It listens on 127.0.0.1 only, on a port the system picks, for one callback:
 *  - a request without our `state` is refused and ignored (any page on this
 *    computer can send a request here; only Google's redirect carries the
 *    state we made up for this sign-in);
 *  - the first request with the right state ends it, and the server closes, so
 *    the code cannot be delivered twice;
 *  - it also closes when the time runs out or the student cancels.
 * The code is never logged.
 */

export type LoopbackFailure = 'timeout' | 'cancelled' | 'denied'

export class LoopbackError extends Error {
  constructor(readonly reason: LoopbackFailure) {
    super(`The sign-in did not complete: ${reason}.`)
    this.name = 'LoopbackError'
  }
}

export interface LoopbackOptions {
  /** The value this sign-in put in the authorization request. */
  state: string
  /** How long to wait for the student to finish in the browser. */
  timeoutMs: number
  signal?: AbortSignal
}

export interface Loopback {
  /** Where Google must send the browser (use it as `redirect_uri`). */
  redirectUri: string
  /** The authorization code. Rejects with a `LoopbackError`. */
  code: Promise<string>
  /** Stop listening now (idempotent). */
  close(): void
}

const CALLBACK_PATH = '/callback'
const MAX_CODE_LENGTH = 2048
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  // The address carries the code: do not pass it on to anything the page loads.
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff',
}

function page(title: string, text: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">${title}</h1><p>${text}</p>`
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

function respond(res: ServerResponse, status: number, body: string, onDone?: () => void): void {
  res.writeHead(status, { ...PAGE_HEADERS, Connection: 'close' })
  res.end(body, onDone)
}

export async function startLoopback(options: LoopbackOptions): Promise<Loopback> {
  if (options.signal?.aborted) throw new LoopbackError('cancelled')
  const server: Server = createServer()
  let settled = false
  // Set the moment a correct callback is taken, so a second one arriving before the server closes is refused.
  let accepted = false
  let resolveCode!: (code: string) => void
  let rejectCode!: (error: LoopbackError) => void
  const code = new Promise<string>((resolve, reject) => {
    resolveCode = resolve
    rejectCode = reject
  })
  // A caller that stops listening early must not leave an unhandled rejection behind.
  code.catch(() => undefined)

  const onAbort = (): void => finish(() => rejectCode(new LoopbackError('cancelled')))

  function shutdown(): void {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
    server.close()
    server.closeAllConnections()
  }

  /** Settle once, then stop listening. */
  function finish(settle: () => void): void {
    if (settled) return
    settled = true
    settle()
    shutdown()
  }

  const timer = setTimeout(() => finish(() => rejectCode(new LoopbackError('timeout'))), options.timeoutMs)

  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    const port = (server.address() as AddressInfo | null)?.port
    // Only a browser sent here by Google's redirect, using the address we gave: refuse
    // anything addressed by another name (a page tricking the browser into a rebinding attack).
    if (req.method !== 'GET' || req.headers.host !== `127.0.0.1:${port}`) {
      respond(res, 400, page('Not accepted', 'This request was not expected.'))
      return
    }
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    if (url.pathname !== CALLBACK_PATH) {
      respond(res, 404, page('Not found', 'Nothing here.'))
      return
    }
    const state = url.searchParams.get('state')
    if (state === null || !sameText(state, options.state)) {
      // Not ours: say no, and keep waiting for the real one.
      respond(res, 400, page('Not accepted', 'This sign-in request did not start in Better University. Go back to the app and try again.'))
      return
    }
    if (accepted) {
      respond(res, 400, page('Already used', 'This sign-in was already completed.'))
      return
    }
    if (url.searchParams.get('error') !== null) {
      accepted = true
      respond(res, 200, page('Sign-in was not completed', 'You can close this tab and go back to Better University.'), () =>
        finish(() => rejectCode(new LoopbackError('denied'))),
      )
      return
    }
    const authorizationCode = url.searchParams.get('code')
    if (!authorizationCode || authorizationCode.length > MAX_CODE_LENGTH) {
      respond(res, 400, page('Not accepted', 'The sign-in answer was incomplete. Go back to the app and try again.'))
      return
    }
    accepted = true
    respond(res, 200, page('You are signed in to Google', 'You can close this tab and go back to Better University.'), () =>
      finish(() => resolveCode(authorizationCode)),
    )
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen({ port: 0, host: '127.0.0.1' }, () => {
        server.off('error', reject)
        resolve()
      })
    })
  } catch (error) {
    clearTimeout(timer)
    throw error
  }
  // After start-up an error has nobody to tell; the timeout ends the wait.
  server.on('error', () => undefined)

  options.signal?.addEventListener('abort', onAbort, { once: true })

  const port = (server.address() as AddressInfo).port
  return {
    redirectUri: `http://127.0.0.1:${port}${CALLBACK_PATH}`,
    code,
    close: () => finish(() => rejectCode(new LoopbackError('cancelled'))),
  }
}
