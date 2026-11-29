import { describe, expect, it } from 'vitest'
import { codeOf, describeErrorCode, ScrapeCancelledError, SecurityCodeTimeoutError } from '../src/main/scraper/errors'

// Every code the library documents (its README, "Errors"), plus the ones the app adds.
const LIBRARY_CODES = [
  'auth_failed',
  'portal_changed',
  'portal_unreachable',
  'portal_identity_blocked',
  'portal_network_blocked',
  'security_code_no_provider',
  'security_code_timeout',
  'security_code_too_many_wrong',
  'chrome_not_installed',
  'rate_limited',
]

describe('describeErrorCode', () => {
  it('has plain words for every library code and the app’s own', () => {
    for (const code of [...LIBRARY_CODES, 'cancelled', 'invalid_details']) {
      const { message } = describeErrorCode(code)
      expect(message.length).toBeGreaterThan(20)
      expect(message).not.toMatch(/net::|Error:|undefined|[a-z]+_[a-z_]+/)
    }
  })

  it('maps the cases the student can act on', () => {
    expect(describeErrorCode('auth_failed')).toMatchObject({ needs: 'details', message: expect.stringMatching(/did not accept your details/) })
    expect(describeErrorCode('chrome_not_installed')).toMatchObject({ needs: 'chrome', message: expect.stringContaining('google.com/chrome') })
    expect(describeErrorCode('portal_unreachable').message).toMatch(/could not be reached/)
    expect(describeErrorCode('portal_network_blocked').message).toMatch(/does not accept this network/)
    expect(describeErrorCode('portal_identity_blocked').message).toMatch(/turned this browser away/)
    expect(describeErrorCode('rate_limited').message).toMatch(/too many requests/)
    expect(describeErrorCode('cancelled').message).toMatch(/Cancelled/)
    expect(describeErrorCode('security_code_timeout').message).toMatch(/No security code was entered/)
    expect(describeErrorCode('security_code_too_many_wrong').message).toMatch(/not accepted too many times/)
  })

  it('gives anything else a general message, never the raw code', () => {
    for (const code of ['unknown', 'something_new', undefined, 'constructor', '__proto__']) {
      const info = describeErrorCode(code)
      expect(info.needs).toBeNull()
      expect(info.message).toMatch(/Something went wrong/)
    }
  })
})

describe('codeOf', () => {
  it('reads a plain code, and nothing else', () => {
    expect(codeOf(new SecurityCodeTimeoutError())).toBe('security_code_timeout')
    expect(codeOf(new ScrapeCancelledError())).toBe('cancelled')
    expect(codeOf({ code: 'auth_failed' })).toBe('auth_failed')
    expect(codeOf({ code: 'ENOENT: /secret/path' })).toBe('unknown')
    expect(codeOf(new Error('boom'))).toBe('unknown')
    expect(codeOf(null)).toBe('unknown')
    expect(codeOf('text')).toBe('unknown')
  })
})
