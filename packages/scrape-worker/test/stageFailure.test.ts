import { PortalAuthError, PortalCompatibilityError, PortalIdentityBlockedError, PortalSecurityCodeError, PortalUnreachableError, ChromeNotInstalledError } from 'msrit-scraper/errors'
import { describe, expect, it } from 'vitest'
import { PORTAL_UNREACHABLE_MESSAGE, SECURITY_CODE_MESSAGES, studentMessage } from '../src/managed/messages.js'
import { runPipelineStage } from '../src/managed/runStage.js'
import type { StageSignal } from '../src/managed/types.js'
import { fakeApi, fakePortal } from './helpers.js'

const env = { SCRAPE_KIND: 'bootstrap', SCRAPE_JOB_ID: 'FIXTURE::bootstrap', SCRAPE_USN: 'FIXTURE', SCRAPE_DD: '01', SCRAPE_MM: '01', SCRAPE_YYYY: '2000', SCRAPE_SECOND_FACTOR_TYPE: 'father_mobile', SCRAPE_SECOND_FACTOR_VALUE: '1234', SCRAPE_ATTEMPT: '1' }

const errors = [
  new PortalUnreachableError(new Error('refused')),
  new PortalIdentityBlockedError(new Error('login not allowed')),
  new PortalCompatibilityError('no dashboard'),
  new ChromeNotInstalledError(),
  new PortalAuthError('wrong details'),
  new PortalSecurityCodeError('timeout'),
  new Error('parser failed for FIXTURE\n  call log: fill("1234")'),
]

describe('a failed stage', () => {
  it.each(errors)('patches and classifies %s', async (error) => {
    const patches: Record<string, unknown>[] = []
    const signals: StageSignal[] = []
    const logs: string[] = []
    const result = await runPipelineStage({
      env,
      api: fakeApi({ updatePipelineJob: async (_: string, body: Record<string, unknown>) => { patches.push(body); return {} } }),
      withPortalSession: fakePortal({}),
      runners: { bootstrap: async () => { throw error } },
      log: (_, message) => logs.push(message),
      emit: (signal) => signals.push(signal),
    })
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({ status: 'error', attempt: 1 })
    expect(patches[0]!.retryable).toBe(!(error instanceof PortalAuthError) && !(error instanceof PortalSecurityCodeError))
    expect(patches[0]!.portal_unreachable).toBe(error instanceof PortalUnreachableError ? true : undefined)
    expect(signals.includes('unreachable')).toBe(error instanceof PortalUnreachableError)
    expect(signals.includes('identity_blocked')).toBe(error instanceof PortalIdentityBlockedError)
    if (error instanceof PortalUnreachableError) expect(patches[0]!.message).toBe(PORTAL_UNREACHABLE_MESSAGE)
    if (error instanceof PortalSecurityCodeError) {
      expect(patches[0]!.message).toBe(SECURITY_CODE_MESSAGES.timeout)
      expect(result.code).toBe(4)
    }
    // The browser's call log, which repeats typed values, never reaches a log line.
    expect(logs.join('\n')).not.toContain('call log')
    expect(studentMessage(undefined)).toBe('')
  })

  it('reports lease loss without a second report', async () => {
    let patches = 0
    const result = await runPipelineStage({
      env,
      api: fakeApi({ updatePipelineJob: async () => { patches++; throw Object.assign(new Error('lost'), { status: 409 }) } }),
      withPortalSession: fakePortal({}),
      runners: { bootstrap: async ({ onStage }) => { await onStage?.('login'); return new Promise<never>(() => {}) } },
      log: () => {},
    })
    expect(result).toMatchObject({ code: 3, halted: true })
    expect(patches).toBe(1)
  })
})
