import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { CredentialVault, InvalidCredentialsError, normalizeCredentials } from '../src/main/credentials'
import {
  createSafeStorageCipher,
  SecureStorageDecryptError,
  SecureStorageUnavailableError,
  type SafeStorageLike,
} from '../src/main/secureStorage'
import { useTempDir } from './helpers'

const USN = 'TEST000XX00'
const PASSWORD = 'not-a-real-password-7731'

/** A fake OS keychain: reversible, and fails on data it did not produce. */
function fakeSafeStorage(overrides: Partial<SafeStorageLike> = {}): SafeStorageLike & {
  encryptStringAsync: Mock<SafeStorageLike['encryptStringAsync']>
} {
  const marker = Buffer.from('FAKEKEYCHAIN:')
  const encryptStringAsync = vi.fn<SafeStorageLike['encryptStringAsync']>(async (plain) =>
    Buffer.concat([marker, Buffer.from(Buffer.from(plain).toString('base64'))]),
  )
  return {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    decryptStringAsync: vi.fn(async (data: Buffer) => {
      if (!data.subarray(0, marker.length).equals(marker)) throw new Error('not ours')
      return { result: Buffer.from(data.subarray(marker.length).toString(), 'base64').toString(), shouldReEncrypt: false }
    }),
    ...overrides,
    encryptStringAsync,
  }
}

describe('CredentialVault', () => {
  const tmp = useTempDir()
  const file = () => join(tmp.path(), 'credentials.bin')
  const spies = () =>
    (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined))

  afterEach(() => vi.restoreAllMocks())

  it('saves through the keychain and loads the same values back', async () => {
    const keychain = fakeSafeStorage()
    const vault = new CredentialVault(createSafeStorageCipher(keychain), file())
    await vault.save({ usn: USN, password: PASSWORD })
    expect(keychain.encryptStringAsync).toHaveBeenCalledOnce()
    expect(await vault.load()).toEqual({ usn: USN, password: PASSWORD })
  })

  it('never writes the USN or password in plain text', async () => {
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage()), file())
    await vault.save({ usn: USN, password: PASSWORD })
    const raw = (await readFile(file())).toString('latin1')
    expect(raw).not.toContain(PASSWORD)
    expect(raw).not.toContain(USN)
  })

  it('status tells a window the USN but never the password', async () => {
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage()), file())
    expect(await vault.status()).toEqual({ saved: false })
    await vault.save({ usn: `  ${USN} `, password: PASSWORD })
    const status = await vault.status()
    expect(status).toEqual({ saved: true, usn: USN })
    expect(JSON.stringify(status)).not.toContain(PASSWORD)
  })

  it('clear forgets everything', async () => {
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage()), file())
    await vault.save({ usn: USN, password: PASSWORD })
    await vault.clear()
    expect(await vault.load()).toBeNull()
    await vault.clear()
  })

  it('does not log, and keeps values out of errors', async () => {
    const logs = spies()
    const writes = vi.spyOn(process.stdout, 'write')
    const errors = vi.spyOn(process.stderr, 'write')
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage()), file())
    await vault.save({ usn: USN, password: PASSWORD })
    await vault.load()
    await vault.status()
    await vault.clear()
    const failure = await vault.save({ usn: USN, password: '' }).catch((error: unknown) => error)
    const failure2 = await vault.save({ usn: 'has space', password: PASSWORD }).catch((error: unknown) => error)
    for (const spy of logs) expect(spy).not.toHaveBeenCalled()
    for (const call of [...writes.mock.calls, ...errors.mock.calls]) {
      expect(String(call[0])).not.toContain(PASSWORD)
    }
    expect(failure).toBeInstanceOf(InvalidCredentialsError)
    expect(String(failure)).not.toContain(PASSWORD)
    expect(String(failure2)).not.toContain(PASSWORD)
    expect(String(failure2)).not.toContain('has space')
  })

  it('rejects bad input before touching the keychain', async () => {
    const keychain = fakeSafeStorage()
    const vault = new CredentialVault(createSafeStorageCipher(keychain), file())
    for (const bad of [null, {}, { usn: 5, password: 'x' }, { usn: '', password: 'x' }, { usn: 'a'.repeat(33), password: 'x' }, { usn: USN }, { usn: USN, password: 'x'.repeat(257) }, { usn: 'a\u0000b', password: 'x' }]) {
      await expect(vault.save(bad)).rejects.toBeInstanceOf(InvalidCredentialsError)
    }
    expect(keychain.encryptStringAsync).not.toHaveBeenCalled()
  })

  it('refuses to save when the keychain is unavailable', async () => {
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage({ isAsyncEncryptionAvailable: async () => false })), file())
    await expect(vault.save({ usn: USN, password: PASSWORD })).rejects.toBeInstanceOf(SecureStorageUnavailableError)
    await expect(readFile(file())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('treats the Linux basic_text backend as no keychain at all', async () => {
    const keychain = fakeSafeStorage({ getSelectedStorageBackend: () => 'basic_text' })
    expect(await createSafeStorageCipher(keychain, 'linux').isAvailable()).toBe(false)
    expect(await createSafeStorageCipher(keychain, 'darwin').isAvailable()).toBe(true)
    const libsecret = fakeSafeStorage({ getSelectedStorageBackend: () => 'gnome_libsecret' })
    expect(await createSafeStorageCipher(libsecret, 'linux').isAvailable()).toBe(true)
  })

  it('reports a keychain that cannot decrypt as a decrypt error', async () => {
    const writer = new CredentialVault(createSafeStorageCipher(fakeSafeStorage()), file())
    await writer.save({ usn: USN, password: PASSWORD })
    const stranger = fakeSafeStorage({
      decryptStringAsync: vi.fn(async () => {
        throw new Error('wrong key')
      }),
    })
    const reader = new CredentialVault(createSafeStorageCipher(stranger), file())
    await expect(reader.load()).rejects.toBeInstanceOf(SecureStorageDecryptError)
  })

  it('asks the keychain again when it says the key has moved on', async () => {
    const decrypt = vi
      .fn()
      .mockResolvedValueOnce({ result: 'stale', shouldReEncrypt: true })
      .mockResolvedValueOnce({ result: JSON.stringify({ usn: USN, password: PASSWORD }), shouldReEncrypt: false })
    const keychain = fakeSafeStorage({ decryptStringAsync: decrypt })
    const vault = new CredentialVault(createSafeStorageCipher(keychain), file())
    await vault.save({ usn: USN, password: PASSWORD })
    expect(await vault.load()).toEqual({ usn: USN, password: PASSWORD })
    expect(decrypt).toHaveBeenCalledTimes(2)
  })
})

describe('normalizeCredentials', () => {
  it('trims the USN and keeps the password exactly', () => {
    expect(normalizeCredentials({ usn: ` ${USN}\n`, password: ' pw ' })).toEqual({ usn: USN, password: ' pw ' })
  })
})
