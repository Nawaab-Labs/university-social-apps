import { createHash, randomBytes } from 'node:crypto'

/**
 * PKCE (RFC 7636) for the Google sign-in (DS-04): the app proves that the
 * program asking for the token is the one that started the sign-in, so a
 * stolen authorization code is useless on its own.
 */

export interface Pkce {
  /** Stays in memory; sent only to Google's token endpoint. */
  verifier: string
  /** Sent in the browser address; the S256 hash of the verifier. */
  challenge: string
}

/** The S256 challenge for a verifier: base64url(SHA-256(verifier)), no padding. */
export function challengeFor(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url')
}

/** 32 random bytes make a 43-character verifier, the shortest RFC 7636 allows and plenty. */
export function createPkce(random: (size: number) => Buffer = randomBytes): Pkce {
  const verifier = random(32).toString('base64url')
  return { verifier, challenge: challengeFor(verifier) }
}

/** An unguessable value for `state` or `nonce`. */
export function randomToken(random: (size: number) => Buffer = randomBytes): string {
  return random(24).toString('base64url')
}
