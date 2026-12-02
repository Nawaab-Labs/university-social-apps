import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalOcrService } from '../src/main/localOcr'

class FakeChild extends EventEmitter {
  exitOnTerm = true
  kill = vi.fn((signal: NodeJS.Signals): boolean => {
    if (signal === 'SIGKILL' || this.exitOnTerm) this.emit('exit', null, signal)
    return true
  })
}

function setup(options: { occupied?: boolean; ready?: boolean; platform?: NodeJS.Platform } = {}) {
  const children: FakeChild[] = []
  let instanceId = ''
  const spawn = vi.fn((_file: string, args: string[]) => {
    instanceId = args[args.indexOf('--instance-id') + 1]!
    const child = new FakeChild()
    children.push(child)
    return child
  })
  const health = vi.fn(async (_signal: AbortSignal): Promise<unknown> => ({ status: 'ok', service: 'msrit-ocr', protocol_version: 1, instance_id: options.ready === false ? 'foreign-instance' : instanceId }))
  const onChange = vi.fn()
  const service = new LocalOcrService({ resourcesPath: '/app/resources', platform: options.platform ?? 'linux', spawn, portAvailable: async () => !options.occupied, health, onChange, readinessMs: 1000, pollMs: 20, stopMs: 100, restartMs: 50 })
  return { service, spawn, health, children, onChange }
}

async function flush(): Promise<void> { for (let i = 0; i < 15; i++) await Promise.resolve() }

afterEach(() => vi.useRealTimers())

describe('bundled on-device OCR lifecycle', () => {
  it('does not start until explicit permission and serializes concurrent callers', async () => {
    const t = setup()
    expect(t.service.state.status).toBe('pending')
    await expect(t.service.ensureReady()).rejects.toThrow()
    await t.service.setConsent('pending')
    expect(t.spawn).not.toHaveBeenCalled()
    const consent = t.service.setConsent('allowed')
    await Promise.all([consent, t.service.ensureReady(), t.service.ensureReady()])
    expect(t.spawn).toHaveBeenCalledOnce()
    expect(t.spawn).toHaveBeenCalledWith(join('/app/resources', 'ocr', 'msrit-ocr'), ['--port', '8765', '--instance-id', expect.stringMatching(/^[a-f0-9-]{36}$/), '--parent-pid', String(process.pid)])
    expect(t.service.state.status).toBe('ready')
    await t.service.stop()
    expect(t.children[0]!.kill).toHaveBeenCalledWith('SIGTERM')
    expect(t.service.state.status).toBe('stopped')
  })

  it('uses the bundled Windows executable on win32', async () => {
    const t = setup({ platform: 'win32' })
    await t.service.setConsent('allowed')
    expect(t.spawn.mock.calls[0]![0]).toBe(join('/app/resources', 'ocr', 'msrit-ocr.exe'))
    await t.service.stop()
  })

  it('refuses an occupied port without adopting or killing another service', async () => {
    const t = setup({ occupied: true })
    await t.service.setConsent('allowed')
    expect(t.service.state).toMatchObject({ status: 'error', message: expect.stringContaining('already in use') })
    expect(t.spawn).not.toHaveBeenCalled()
    expect(t.health).not.toHaveBeenCalled()
    await t.service.stop()
    expect(t.children).toHaveLength(0)
  })

  it('requires the exact helper identity and bounds readiness', async () => {
    vi.useFakeTimers()
    const t = setup({ ready: false })
    const consent = t.service.setConsent('allowed')
    await vi.advanceTimersByTimeAsync(1100)
    await consent
    expect(t.service.state.status).toBe('error')
    expect(t.children[0]!.kill).toHaveBeenCalledWith('SIGTERM')
    expect(t.spawn).toHaveBeenCalledOnce()
  })

  it.each([
    { status: 'ok', service: 'something-else', protocol_version: 1 },
    { status: 'ok', service: 'msrit-ocr', protocol_version: 2 },
    { status: 'error', service: 'msrit-ocr', protocol_version: 1 },
  ])('rejects an incompatible health response: %j', async (body) => {
    vi.useFakeTimers()
    const t = setup()
    t.health.mockImplementation(async () => ({ ...body, instance_id: t.spawn.mock.calls[0]?.[1][3] }))
    const consent = t.service.setConsent('allowed')
    await vi.advanceTimersByTimeAsync(1100)
    await consent
    expect(t.service.state.status).toBe('error')
  })

  it('cancels one readiness waiter without killing the shared helper', async () => {
    const t = setup()
    let release!: (value: unknown) => void
    t.health.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    const consent = t.service.setConsent('allowed')
    const abort = new AbortController()
    const waiter = t.service.ensureReady(abort.signal)
    const rejected = expect(waiter).rejects.toThrow('cancelled')
    await flush()
    abort.abort()
    await rejected
    expect(t.children[0]!.kill).not.toHaveBeenCalled()
    release({ status: 'ok', service: 'msrit-ocr', protocol_version: 1, instance_id: t.spawn.mock.calls[0]![1][3] })
    await consent
    expect(t.service.state.status).toBe('ready')
    await t.service.stop()
  })

  it('revokes consent during startup and can start a new instance after permission is restored', async () => {
    const t = setup()
    t.health.mockImplementation((_signal) => new Promise(() => undefined))
    const consent = t.service.setConsent('allowed')
    await flush()
    await t.service.setConsent('denied')
    await consent
    expect(t.service.state.status).toBe('disabled')
    expect(t.children[0]!.kill).toHaveBeenCalledWith('SIGTERM')
    t.health.mockImplementation(async () => ({ status: 'ok', service: 'msrit-ocr', protocol_version: 1, instance_id: t.spawn.mock.calls.at(-1)![1][3] }))
    await t.service.setConsent('allowed')
    expect(t.service.state.status).toBe('ready')
    expect(t.spawn).toHaveBeenCalledTimes(2)
    await t.service.stop()
  })

  it('escalates only its own unresponsive child from TERM to KILL', async () => {
    vi.useFakeTimers()
    const t = setup()
    await t.service.setConsent('allowed')
    t.children[0]!.exitOnTerm = false
    const stopped = t.service.stop()
    await vi.advanceTimersByTimeAsync(101)
    await stopped
    expect(t.children[0]!.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']])
  })

  it('surfaces crashes and restarts at most twice while consent remains allowed', async () => {
    vi.useFakeTimers()
    const t = setup()
    await t.service.setConsent('allowed')
    for (let i = 0; i < 3; i++) {
      t.children[i]!.emit('exit', 1, null)
      expect(t.service.state.status).toBe('error')
      await vi.advanceTimersByTimeAsync(60)
    }
    expect(t.spawn).toHaveBeenCalledTimes(3)
    expect(t.service.state.status).toBe('error')
    await expect(t.service.ensureReady()).rejects.toThrow()
    expect(t.spawn).toHaveBeenCalledTimes(3)
    await t.service.stop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.spawn).toHaveBeenCalledTimes(3)
  })
})
