import { describe, expect, it } from 'vitest'
import { challengeFor, createPkce, randomToken } from '../src/main/google/pkce'

describe('PKCE', () => {
  it('hashes the verifier the way RFC 7636 appendix B shows', () => {
    expect(challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })

  it('makes a verifier of 43 URL-safe characters and its matching challenge', () => {
    const { verifier, challenge } = createPkce()
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(challenge).toBe(challengeFor(verifier))
    expect(challenge).not.toBe(verifier)
  })

  it('never repeats', () => {
    const seen = new Set(Array.from({ length: 50 }, () => createPkce().verifier))
    expect(seen.size).toBe(50)
    expect(new Set(Array.from({ length: 50 }, () => randomToken())).size).toBe(50)
  })

  it('draws its randomness from the source it is given', () => {
    const fixed = (size: number) => Buffer.alloc(size, 7)
    expect(createPkce(fixed).verifier).toBe(Buffer.alloc(32, 7).toString('base64url'))
  })
})
