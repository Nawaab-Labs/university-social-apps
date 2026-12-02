import { describe, expect, it } from 'vitest'
import * as library from 'msrit-scraper'
import { codeOf, codeOfEntry, describeErrorCode, ScrapeCancelledError, SecurityCodeTimeoutError } from '../src/main/scraper/errors'

// Every code the library documents (its README, "Errors"), plus the ones the app adds.
const LIBRARY_CODES = [
  'auth_failed',
  'portal_changed',
  'portal_unreachable',
  'portal_identity_blocked',
  'portal_network_blocked',
  'security_code_abstained',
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

// The installed npm package's error classes and codes, one mapping each.
const lib = library as unknown as {
  ERROR_CODES: Record<string, string>
  [name: string]: unknown
}
const EXPECTED: Record<string, { className: string; message: RegExp; needs: 'details' | 'chrome' | null }> = {
  auth_failed: { className: 'PortalAuthError', message: /did not accept your details/, needs: 'details' },
  portal_changed: { className: 'PortalCompatibilityError', message: /looks different/, needs: null },
  portal_unreachable: { className: 'PortalUnreachableError', message: /could not be reached/, needs: null },
  portal_identity_blocked: { className: 'PortalIdentityBlockedError', message: /turned this browser away/, needs: null },
  portal_network_blocked: { className: 'PortalNetworkBlockedError', message: /does not accept this network/, needs: null },
  security_code_abstained: { className: 'PortalSecurityCodeError', message: /could not be read confidently/, needs: null },
  security_code_no_provider: { className: 'PortalSecurityCodeError', message: /could not show it/, needs: null },
  security_code_timeout: { className: 'PortalSecurityCodeError', message: /No security code was entered/, needs: null },
  security_code_too_many_wrong: { className: 'PortalSecurityCodeError', message: /not accepted too many times/, needs: null },
  chrome_not_installed: { className: 'ChromeNotInstalledError', message: /google\.com\/chrome/, needs: 'chrome' },
  rate_limited: { className: 'RateLimitedError', message: /too many requests/, needs: null },
}

describe('every code of the real msrit-scraper library', () => {
  it('is covered here, so a new library code cannot slip through as "Something went wrong"', () => {
    expect(Object.values(lib.ERROR_CODES).sort()).toEqual(Object.keys(EXPECTED).sort())
  })

  it.each(Object.entries(EXPECTED))('%s has its own plain message', (code, expected) => {
    const info = describeErrorCode(code)
    expect(info.message).toMatch(expected.message)
    expect(info.message).not.toMatch(/Something went wrong/)
    expect(info.needs).toBe(expected.needs)
  })

  it.each(Object.entries(EXPECTED))('%s: the library class carries that code', (code, expected) => {
    const make = (): Error => {
      if (expected.className === 'PortalSecurityCodeError') return new (lib['PortalSecurityCodeError'] as new (r: string) => Error)(code.replace('security_code_', ''))
      return new (lib[expected.className] as new (m?: string) => Error)('x')
    }
    expect(codeOf(make())).toBe(code)
  })
})

describe('codeOfEntry', () => {
  it('keeps a real code as it is', () => {
    expect(codeOfEntry({ stage: 'login', code: 'rate_limited', message: 'x' })).toBe('rate_limited')
    expect(codeOfEntry({ stage: 'academics', code: 'unknown', message: 'Login failed: nope' })).toBe('unknown')
  })

  it('reads a codeless "Login failed" refusal of the details as the wrong-details code', () => {
    const entry = { stage: 'login', code: 'unknown', message: 'Login failed: the portal kept us on the verification form — wrong USN/DOB/second factor.' }
    expect(codeOfEntry(entry)).toBe('auth_failed')
    expect(describeErrorCode(codeOfEntry(entry)).message).toMatch(/did not accept your details/)
    expect(codeOfEntry({ stage: 'login', message: 'Login failed: x' })).toBe('auth_failed')
  })

  it('does not guess for anything else', () => {
    expect(codeOfEntry({ stage: 'login', code: 'unknown', message: 'Target closed' })).toBe('unknown')
    expect(codeOfEntry({ stage: 'login' })).toBe('unknown')
  })
})
