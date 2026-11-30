import { request } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { LoopbackError, startLoopback, type Loopback } from '../src/main/google/loopback'

const STATE = 'state-value-for-this-sign-in'

describe('loopback listener', () => {
  const open: Loopback[] = []
  afterEach(() => {
    for (const l of open.splice(0)) l.close()
  })
  async function start(options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Loopback> {
    const l = await startLoopback({ state: STATE, timeoutMs: options.timeoutMs ?? 10_000, signal: options.signal })
    open.push(l)
    return l
  }
  const call = (l: Loopback, query: string, init?: RequestInit) => fetch(`${l.redirectUri}${query}`, init)

  it('listens on 127.0.0.1 at a random port and gives the redirect address', async () => {
    const a = await start()
    const b = await start()
    expect(a.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(a.redirectUri).not.toBe(b.redirectUri)
  })

  it('hands over the code when the state matches', async () => {
    const l = await start()
    const answer = await call(l, `?state=${STATE}&code=4%2Fabc`)
    expect(answer.status).toBe(200)
    expect(answer.headers.get('referrer-policy')).toBe('no-referrer')
    expect(answer.headers.get('cache-control')).toBe('no-store')
    expect(await answer.text()).not.toContain('abc')
    await expect(l.code).resolves.toBe('4/abc')
  })

  it('refuses a wrong or missing state, and keeps waiting for the right one', async () => {
    const l = await start()
    expect((await call(l, '?state=other&code=evil')).status).toBe(400)
    expect((await call(l, '?code=evil')).status).toBe(400)
    expect((await call(l, `?state=${STATE}x&code=evil`)).status).toBe(400)
    expect((await call(l, `?state=${STATE.slice(1)}&code=evil`)).status).toBe(400)
    // Still open: the real redirect works.
    expect((await call(l, `?state=${STATE}&code=good`)).status).toBe(200)
    await expect(l.code).resolves.toBe('good')
  })

  it('takes only one callback: the server is gone afterwards', async () => {
    const l = await start()
    await call(l, `?state=${STATE}&code=first`)
    await expect(l.code).resolves.toBe('first')
    await expect(call(l, `?state=${STATE}&code=second`)).rejects.toThrow()
  })

  it('refuses a second correct callback that arrives before the server has closed', async () => {
    const l = await start()
    const answers = await Promise.allSettled([call(l, `?state=${STATE}&code=one`), call(l, `?state=${STATE}&code=two`)])
    // The loser is told no, or its connection is cut as the server closes. Never a second 200.
    const accepted = answers.filter((a) => a.status === 'fulfilled' && a.value.status === 200)
    expect(accepted).toHaveLength(1)
    await expect(l.code).resolves.toMatch(/^(one|two)$/)
  })

  it('only answers GET on its own path', async () => {
    const l = await start()
    expect((await call(l, `?state=${STATE}&code=x`, { method: 'POST' })).status).toBe(400)
    expect((await fetch(l.redirectUri.replace('/callback', '/other') + `?state=${STATE}&code=x`)).status).toBe(404)
    expect((await call(l, `?state=${STATE}&code=good`)).status).toBe(200)
    await expect(l.code).resolves.toBe('good')
  })

  it('refuses a request addressed by another host name (DNS rebinding)', async () => {
    const l = await start()
    const url = new URL(l.redirectUri)
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port: Number(url.port), path: `/callback?state=${STATE}&code=x`, headers: { Host: `evil.example:${url.port}` } },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        },
      )
      req.on('error', reject)
      req.end()
    })
    expect(status).toBe(400)
    expect((await call(l, `?state=${STATE}&code=good`)).status).toBe(200)
  })

  it('ends with "denied" when the student refuses, after checking the state', async () => {
    const l = await start()
    expect((await call(l, '?error=access_denied&state=nope')).status).toBe(400)
    expect((await call(l, `?error=access_denied&state=${STATE}`)).status).toBe(200)
    await expect(l.code).rejects.toMatchObject({ name: 'LoopbackError', reason: 'denied' })
  })

  it('refuses a callback with no code, or an absurdly long one', async () => {
    const l = await start()
    expect((await call(l, `?state=${STATE}`)).status).toBe(400)
    expect((await call(l, `?state=${STATE}&code=${'a'.repeat(3000)}`)).status).toBe(400)
    expect((await call(l, `?state=${STATE}&code=ok`)).status).toBe(200)
  })

  it('gives up after the timeout and stops listening', async () => {
    const l = await start({ timeoutMs: 40 })
    await expect(l.code).rejects.toMatchObject({ reason: 'timeout' })
    await expect(call(l, `?state=${STATE}&code=late`)).rejects.toThrow()
  })

  it('stops when the student cancels', async () => {
    const controller = new AbortController()
    const l = await start({ signal: controller.signal })
    controller.abort()
    await expect(l.code).rejects.toMatchObject({ reason: 'cancelled' })
    await expect(call(l, `?state=${STATE}&code=late`)).rejects.toThrow()
  })

  it('does not even listen when it was cancelled before it started', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(start({ signal: controller.signal })).rejects.toBeInstanceOf(LoopbackError)
  })

  it('close() is safe to call twice and after it finished', async () => {
    const l = await start()
    await call(l, `?state=${STATE}&code=done`)
    l.close()
    l.close()
    await expect(l.code).resolves.toBe('done')
  })
})
