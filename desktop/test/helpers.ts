import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import type { Cipher } from '../src/main/secureStorage'

/**
 * A real cipher (AES-256-GCM) standing in for the OS keychain in tests, so
 * "wrong key" and "tampered file" behave as they would with a real key.
 */
export function aesCipher(key: Buffer = randomBytes(32), available = true): Cipher {
  return {
    isAvailable: async () => available,
    async encrypt(plain) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), body])
    },
    async decrypt(data) {
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      decipher.setAuthTag(data.subarray(12, 28))
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
    },
  }
}

/** A fresh temporary directory per test, removed afterwards. */
export function useTempDir(): { path: () => string } {
  let dir = ''
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bu-desktop-test-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })
  return { path: () => dir }
}
