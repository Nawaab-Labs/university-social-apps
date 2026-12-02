import { describe, expect, it, vi } from 'vitest'
import { createSafeStorageCipher, type SafeStorageLike } from '../src/main/secureStorage'

/** Electron's safeStorage as it behaves on Windows: DPAPI, no storage-backend choice to report. */
function windowsSafeStorage(available = true): SafeStorageLike {
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (plain) => Buffer.from(`dpapi:${plain}`),
    decryptStringAsync: async (data) => ({ result: data.toString().replace(/^dpapi:/, ''), shouldReEncrypt: false }),
  }
}

describe('createSafeStorageCipher on Windows', () => {
  it('is available whenever DPAPI is, without asking for a Linux storage backend', async () => {
    const getSelectedStorageBackend = vi.fn(() => 'basic_text')
    const cipher = createSafeStorageCipher({ ...windowsSafeStorage(), getSelectedStorageBackend }, 'win32')
    expect(await cipher.isAvailable()).toBe(true)
    expect(getSelectedStorageBackend).not.toHaveBeenCalled()
  })

  it('is unavailable when Electron says it cannot encrypt', async () => {
    expect(await createSafeStorageCipher(windowsSafeStorage(false), 'win32').isAvailable()).toBe(false)
  })

  it('round-trips a value', async () => {
    const cipher = createSafeStorageCipher(windowsSafeStorage(), 'win32')
    expect((await cipher.encrypt('1MS22CS001')).toString()).not.toBe('1MS22CS001')
    expect(await cipher.decrypt(await cipher.encrypt('1MS22CS001'))).toBe('1MS22CS001')
  })
})

describe('createSafeStorageCipher on Linux', () => {
  it('refuses the hard-coded "basic_text" backend', async () => {
    const storage = { ...windowsSafeStorage(), getSelectedStorageBackend: () => 'basic_text' }
    expect(await createSafeStorageCipher(storage, 'linux').isAvailable()).toBe(false)
    expect(await createSafeStorageCipher({ ...storage, getSelectedStorageBackend: () => 'gnome_libsecret' }, 'linux').isAvailable()).toBe(true)
  })
})
