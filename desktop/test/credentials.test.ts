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

const USN = '1XX00YY000'
const FACTOR = '58392716'
/** Obviously fake details. */
const CREDS = { usn: USN, dob: { dd: '07', mm: '03', yyyy: '2001' }, secondFactor: { type: 'father_mobile', value: FACTOR } } as const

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

/**
 * Wraps a fake `decryptStringAsync` so it only misbehaves for the stored file: the cipher's own
 * start-up check (a throwaway string) must still pass, as it does for a keychain that works but
 * holds a different key from the one that wrote the file.
 */
function exceptForProbe(fake: SafeStorageLike['decryptStringAsync']): SafeStorageLike['decryptStringAsync'] {
  return async (data) => {
    const text = Buffer.from(data.subarray('FAKEKEYCHAIN:'.length).toString(), 'base64').toString()
    return text === 'better-university-keychain-probe' ? { result: text, shouldReEncrypt: false } : fake(data)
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
    await vault.save(CREDS)
    // The cipher tries the keychain once with a throwaway string before the first real save.
    expect(keychain.encryptStringAsync.mock.calls.at(-1)?.[0]).toContain(USN)
    expect(await vault.load()).toEqual(CREDS)
  })

  it('never writes the USN, date of birth or second factor in plain text', async () => {
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage()), file())
    await vault.save(CREDS)
    const raw = (await readFile(file())).toString('latin1')
    expect(raw).not.toContain(FACTOR)
    expect(raw).not.toContain(USN)
    expect(raw).not.toContain('2001')
  })

  it('status tells a window the USN but nothing else', async () => {
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage()), file())
    expect(await vault.status()).toEqual({ saved: false })
    await vault.save({ ...CREDS, usn: `  ${USN.toLowerCase()} ` })
    const status = await vault.status()
    expect(status).toEqual({ saved: true, usn: USN })
    expect(JSON.stringify(status)).not.toContain(FACTOR)
    expect(JSON.stringify(status)).not.toContain('2001')
  })

  it('clear forgets everything ("Forget my details")', async () => {
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage()), file())
    await vault.save(CREDS)
    await vault.clear()
    expect(await vault.load()).toBeNull()
    await expect(readFile(file())).rejects.toMatchObject({ code: 'ENOENT' })
    await vault.clear()
  })

  it('does not log, and keeps values out of errors', async () => {
    const logs = spies()
    const writes = vi.spyOn(process.stdout, 'write')
    const errors = vi.spyOn(process.stderr, 'write')
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage()), file())
    await vault.save(CREDS)
    await vault.load()
    await vault.status()
    await vault.clear()
    const failure = await vault.save({ ...CREDS, secondFactor: { type: 'father_mobile', value: `${FACTOR}x` } }).catch((error: unknown) => error)
    const failure2 = await vault.save({ ...CREDS, usn: 'has space' }).catch((error: unknown) => error)
    for (const spy of logs) expect(spy).not.toHaveBeenCalled()
    for (const call of [...writes.mock.calls, ...errors.mock.calls]) {
      expect(String(call[0])).not.toContain(FACTOR)
    }
    expect(failure).toBeInstanceOf(InvalidCredentialsError)
    expect(String(failure)).not.toContain(FACTOR)
    expect(String(failure2)).not.toContain('has space')
  })

  it('rejects bad input before touching the keychain', async () => {
    const keychain = fakeSafeStorage()
    const vault = new CredentialVault(createSafeStorageCipher(keychain), file())
    const bad = [
      null,
      {},
      { ...CREDS, usn: 5 },
      { ...CREDS, usn: '' },
      { ...CREDS, usn: 'a'.repeat(33) },
      { ...CREDS, usn: 'XX00YY000' },
      { usn: USN },
      { ...CREDS, dob: { dd: '31', mm: '02', yyyy: '2001' } },
      { ...CREDS, dob: { dd: '01', mm: '01', yyyy: '1800' } },
      { ...CREDS, dob: { dd: '1', mm: '1', yyyy: '2999' } },
      { ...CREDS, dob: 'yesterday' },
      { ...CREDS, secondFactor: { type: 'pet_name', value: '1234' } },
      { ...CREDS, secondFactor: { type: 'abc_id', value: '12ab' } },
      { ...CREDS, secondFactor: { type: 'abc_id', value: '' } },
      { ...CREDS, secondFactor: { type: 'abc_id', value: '1'.repeat(13) } },
      { ...CREDS, secondFactor: 'father_mobile' },
    ]
    for (const input of bad) await expect(vault.save(input)).rejects.toBeInstanceOf(InvalidCredentialsError)
    expect(keychain.encryptStringAsync).not.toHaveBeenCalled()
  })

  it('names the field that is wrong, and only the field', async () => {
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage()), file())
    await expect(vault.save({ ...CREDS, usn: '' })).rejects.toMatchObject({ field: 'usn' })
    await expect(vault.save({ ...CREDS, dob: { dd: '99', mm: '1', yyyy: '2000' } })).rejects.toMatchObject({ field: 'dob' })
    await expect(vault.save({ ...CREDS, secondFactor: { type: 'abc_id', value: 'x' } })).rejects.toMatchObject({ field: 'secondFactor' })
  })

  it('refuses to save when the keychain is unavailable', async () => {
    const vault = new CredentialVault(createSafeStorageCipher(fakeSafeStorage({ isAsyncEncryptionAvailable: async () => false }), 'linux'), file())
    await expect(vault.save(CREDS)).rejects.toBeInstanceOf(SecureStorageUnavailableError)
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
    await writer.save(CREDS)
    const stranger = fakeSafeStorage({
      decryptStringAsync: exceptForProbe(async () => {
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
      .mockResolvedValueOnce({ result: JSON.stringify(CREDS), shouldReEncrypt: false })
    const keychain = fakeSafeStorage({ decryptStringAsync: exceptForProbe(decrypt) })
    const vault = new CredentialVault(createSafeStorageCipher(keychain), file())
    await vault.save(CREDS)
    expect(await vault.load()).toEqual(CREDS)
    expect(decrypt).toHaveBeenCalledTimes(2)
  })

  it('treats a file from before DESK-08 (USN and password) as nothing saved', async () => {
    const decrypt = vi.fn(async () => ({ result: JSON.stringify({ usn: USN, password: 'x' }), shouldReEncrypt: false }))
    const keychain = fakeSafeStorage({ decryptStringAsync: exceptForProbe(decrypt) })
    const vault = new CredentialVault(createSafeStorageCipher(keychain), file())
    await vault.save(CREDS)
    expect(await vault.load()).toBeNull()
    expect(await vault.status()).toEqual({ saved: false })
  })
})

describe('normalizeCredentials', () => {
  it('trims and upper-cases the USN, pads the date and keeps the digits exactly', () => {
    expect(
      normalizeCredentials({ usn: ` ${USN.toLowerCase()}\n`, dob: { dd: '7', mm: '3', yyyy: '2001' }, secondFactor: { type: 'abc_id', value: '0042' } }),
    ).toEqual({ usn: USN, dob: { dd: '07', mm: '03', yyyy: '2001' }, secondFactor: { type: 'abc_id', value: '0042' } })
  })

  it('accepts a temporary USN', () => {
    expect(normalizeCredentials({ ...CREDS, usn: '1XX00YY000-T' }).usn).toBe('1XX00YY000-T')
  })
})
