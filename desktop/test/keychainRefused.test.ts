import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CredentialVault } from '../src/main/credentials'
import { SendHistoryStore } from '../src/main/desktop/historyStore'
import { SessionStore } from '../src/main/desktop/sessionStore'
import { ResultStore } from '../src/main/resultStore'
import {
  createSafeStorageCipher,
  readEncryptedFile,
  removeFile,
  saveSessionToKeychain,
  SecureStorageUnavailableError,
  writeEncryptedFile,
  type SafeStorageLike,
} from '../src/main/secureStorage'
import { sampleAcademics } from './fixtures'
import { useTempDir } from './helpers'

const USN = '1XX00YY000'
const FACTOR = '58392716'
const CREDS = { usn: USN, dob: { dd: '07', mm: '03', yyyy: '2001' }, secondFactor: { type: 'father_mobile', value: FACTOR } } as const
const MARKER = Buffer.from('FAKEKEYCHAIN:')

const seal = (plain: string): Buffer => Buffer.concat([MARKER, Buffer.from(Buffer.from(plain).toString('base64'))])
const open = (data: Buffer): string => Buffer.from(data.subarray(MARKER.length).toString(), 'base64').toString()

/** A keychain that gives its key. `give` flips it, like a student changing their answer. */
function keychain(state: { give: boolean }, extra: Partial<SafeStorageLike> = {}): SafeStorageLike {
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (plain) => {
      if (!state.give) throw new Error('Error while encrypting the text provided to safeStorage.encryptStringAsync.')
      return seal(plain)
    },
    decryptStringAsync: async (data) => {
      if (!state.give) throw new Error('safeStorage.decryptStringAsync is temporarily unavailable. Please try again.')
      return { result: open(data), shouldReEncrypt: false }
    },
    ...extra,
  }
}

async function filesIn(dir: string): Promise<string[]> {
  return (await readdir(dir)).sort()
}

describe('what the keychain answered', () => {
  it('is ready when a throwaway string goes round', async () => {
    expect(await createSafeStorageCipher(keychain({ give: true }), 'darwin').keychain!.status()).toBe('ready')
  })

  it('is refused on macOS when Electron says it is available but encrypting fails (a clicked Deny)', async () => {
    const cipher = createSafeStorageCipher(keychain({ give: false }), 'darwin')
    expect(await cipher.keychain!.status()).toBe('refused')
    expect(await cipher.isAvailable()).toBe(true)
  })

  it('is refused on macOS when Electron says it is not available: every Mac has a keychain', async () => {
    const cipher = createSafeStorageCipher(keychain({ give: true }, { isAsyncEncryptionAvailable: async () => false }), 'darwin')
    expect(await cipher.keychain!.status()).toBe('refused')
  })

  it('is refused when only the decrypt half fails', async () => {
    const half = keychain({ give: true }, {
      decryptStringAsync: async () => {
        throw new Error('safeStorage.decryptStringAsync is temporarily unavailable. Please try again.')
      },
    })
    expect(await createSafeStorageCipher(half, 'darwin').keychain!.status()).toBe('refused')
  })

  it('is refused when availability itself rejects on macOS', async () => {
    const broken = keychain({ give: true }, {
      isAsyncEncryptionAvailable: async () => {
        throw new Error('boom')
      },
    })
    expect(await createSafeStorageCipher(broken, 'darwin').keychain!.status()).toBe('refused')
  })

  it('is unavailable, not refused, on Linux with only the hard-coded basic_text store', async () => {
    const cipher = createSafeStorageCipher(keychain({ give: true }, { getSelectedStorageBackend: () => 'basic_text' }), 'linux')
    expect(await cipher.keychain!.status()).toBe('unavailable')
    expect(await cipher.isAvailable()).toBe(false)
  })

  it('is unavailable on Linux and Windows when Electron says it cannot encrypt', async () => {
    const none = keychain({ give: true }, { isAsyncEncryptionAvailable: async () => false })
    for (const platform of ['linux', 'win32'] as const) {
      expect(await createSafeStorageCipher(none, platform).keychain!.status()).toBe('unavailable')
    }
  })

  it('asks the keychain once, not on every call', async () => {
    const state = { give: true }
    const encryptStringAsync = vi.fn(async (plain: string) => seal(plain))
    const cipher = createSafeStorageCipher(keychain(state, { encryptStringAsync }), 'darwin')
    await cipher.isAvailable()
    await cipher.isAvailable()
    await cipher.keychain!.status()
    expect(encryptStringAsync).toHaveBeenCalledTimes(1)
  })
})

describe('a refused keychain: this run only, in memory', () => {
  const tmp = useTempDir()
  const refusedCipher = () => createSafeStorageCipher(keychain({ give: false }), 'darwin')

  it('lets the student save details and read them back, and writes nothing', async () => {
    const vault = new CredentialVault(refusedCipher(), join(tmp.path(), 'credentials.bin'))
    await vault.save(CREDS)
    expect(await vault.load()).toEqual(CREDS)
    expect(await vault.status()).toEqual({ saved: true, usn: USN })
    expect(await filesIn(tmp.path())).toEqual([])
  })

  it('keeps results, sign-in and send history in memory too, and writes nothing', async () => {
    const cipher = refusedCipher()
    const results = new ResultStore({ cipher, filePath: join(tmp.path(), 'results.bin') })
    await results.save('academics', sampleAcademics())
    expect(await results.load('academics')).toEqual(sampleAcademics())
    expect(await results.savedAt('academics')).toBeInstanceOf(Date)

    const history = new SendHistoryStore(cipher, join(tmp.path(), 'send-history.bin'))
    expect(await history.list()).toEqual([])
    const sessions = new SessionStore(cipher, join(tmp.path(), 'desktop-session.bin'))
    expect(await sessions.load()).toBeNull()

    expect(await filesIn(tmp.path())).toEqual([])
  })

  it('never writes the details unencrypted, or encrypted with a key that dies with the run', async () => {
    const cipher = refusedCipher()
    await new CredentialVault(cipher, join(tmp.path(), 'credentials.bin')).save(CREDS)
    await expect(stat(join(tmp.path(), 'credentials.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(JSON.stringify([...cipher.keychain!.memory.keys()])).not.toContain(FACTOR)
  })

  it('forgets everything when the run ends: a new cipher starts empty', async () => {
    await new CredentialVault(refusedCipher(), join(tmp.path(), 'credentials.bin')).save(CREDS)
    expect(await new CredentialVault(refusedCipher(), join(tmp.path(), 'credentials.bin')).load()).toBeNull()
  })

  it('leaves a file saved in an earlier run alone, locked, and says nothing is saved', async () => {
    const path = join(tmp.path(), 'credentials.bin')
    await new CredentialVault(createSafeStorageCipher(keychain({ give: true }), 'darwin'), path).save(CREDS)
    const before = await readFile(path)

    const vault = new CredentialVault(refusedCipher(), path)
    expect(await vault.status()).toEqual({ saved: false })
    expect(await vault.load()).toBeNull()
    await vault.save({ ...CREDS, usn: '1XX00YY001' })
    expect(await readFile(path)).toEqual(before)
  })

  it('"Forget my details" removes the memory copy and the file', async () => {
    const path = join(tmp.path(), 'credentials.bin')
    await new CredentialVault(createSafeStorageCipher(keychain({ give: true }), 'darwin'), path).save(CREDS)
    const cipher = refusedCipher()
    const vault = new CredentialVault(cipher, path)
    await vault.save(CREDS)
    await vault.clear()
    expect(await vault.load()).toBeNull()
    expect(cipher.keychain!.memory.size).toBe(0)
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('still refuses to store anything when there is no keychain at all', async () => {
    const cipher = createSafeStorageCipher(keychain({ give: true }, { getSelectedStorageBackend: () => 'basic_text' }), 'linux')
    await expect(writeEncryptedFile(cipher, join(tmp.path(), 'x.bin'), 'secret')).rejects.toBeInstanceOf(SecureStorageUnavailableError)
    expect(cipher.keychain!.memory.size).toBe(0)
    expect(await filesIn(tmp.path())).toEqual([])
  })

  it('removeFile without a cipher still just removes the file', async () => {
    const path = join(tmp.path(), 'a.bin')
    await writeFile(path, 'x')
    await removeFile(path)
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('Save my details', () => {
  const tmp = useTempDir()

  it('still refused: reports it, keeps the memory copy, writes nothing', async () => {
    const cipher = createSafeStorageCipher(keychain({ give: false }), 'darwin')
    const path = join(tmp.path(), 'credentials.bin')
    await new CredentialVault(cipher, path).save(CREDS)
    expect(await saveSessionToKeychain(cipher)).toBe('refused')
    expect(cipher.keychain!.memory.size).toBe(1)
    expect(await new CredentialVault(cipher, path).load()).toEqual(CREDS)
    expect(await filesIn(tmp.path())).toEqual([])
  })

  it('allowed this time: writes the memory copy to disk, encrypted, and empties memory', async () => {
    const state = { give: false }
    const cipher = createSafeStorageCipher(keychain(state), 'darwin')
    const path = join(tmp.path(), 'credentials.bin')
    const resultsPath = join(tmp.path(), 'results.bin')
    await new CredentialVault(cipher, path).save(CREDS)
    await new ResultStore({ cipher, filePath: resultsPath }).save('academics', sampleAcademics())

    state.give = true
    expect(await saveSessionToKeychain(cipher)).toBe('ready')
    expect(cipher.keychain!.memory.size).toBe(0)
    expect(await filesIn(tmp.path())).toEqual(['credentials.bin', 'results.bin'])
    const raw = (await readFile(path)).toString('latin1')
    expect(raw).not.toContain(FACTOR)
    expect(raw).not.toContain(USN)

    // A later run with the key reads what was saved.
    const later = createSafeStorageCipher(keychain({ give: true }), 'darwin')
    expect(await new CredentialVault(later, path).load()).toEqual(CREDS)
    expect(await new ResultStore({ cipher: later, filePath: resultsPath }).load('academics')).toEqual(sampleAcademics())
    // And from now on this run writes straight to disk.
    await new CredentialVault(cipher, path).save({ ...CREDS, usn: '1XX00YY001' })
    expect((await new CredentialVault(later, path).load())?.usn).toBe('1XX00YY001')
    expect(cipher.keychain!.memory.size).toBe(0)
  })

  it('falls back to the older synchronous calls, which ask the keychain again, when the async ones stay refused', async () => {
    const state = { give: false }
    const sync = { allowed: false }
    const cipher = createSafeStorageCipher(
      keychain(state, {
        isEncryptionAvailable: () => sync.allowed,
        encryptString: (plain) => seal(plain),
        decryptString: (data) => open(data),
      }),
      'darwin',
    )
    const path = join(tmp.path(), 'credentials.bin')
    await new CredentialVault(cipher, path).save(CREDS)

    expect(await saveSessionToKeychain(cipher)).toBe('refused')
    expect(await filesIn(tmp.path())).toEqual([])

    sync.allowed = true
    expect(await saveSessionToKeychain(cipher)).toBe('ready')
    expect(await filesIn(tmp.path())).toEqual(['credentials.bin'])
    expect(await new CredentialVault(cipher, path).load()).toEqual(CREDS)
    // Ciphertext is the same format whichever call made it.
    expect(await new CredentialVault(createSafeStorageCipher(keychain({ give: true }), 'darwin'), path).load()).toEqual(CREDS)
  })

  it('does nothing and says so when there is no keychain at all', async () => {
    const cipher = createSafeStorageCipher(keychain({ give: true }, { getSelectedStorageBackend: () => 'basic_text' }), 'linux')
    expect(await saveSessionToKeychain(cipher)).toBe('unavailable')
  })

  it('is a no-op when the keychain was already fine', async () => {
    const cipher = createSafeStorageCipher(keychain({ give: true }), 'darwin')
    expect(await saveSessionToKeychain(cipher)).toBe('ready')
    await writeEncryptedFile(cipher, join(tmp.path(), 'a.bin'), 'x')
    expect(await readEncryptedFile(cipher, join(tmp.path(), 'a.bin'))).toBe('x')
  })

  it('two clicks share one check, not two keychain prompts', async () => {
    const state = { give: false }
    let probes = 0
    const cipher = createSafeStorageCipher(
      keychain(state, {
        encryptStringAsync: async (plain) => {
          probes += 1
          await new Promise((resolve) => setTimeout(resolve, 20))
          if (!state.give) throw new Error('refused')
          return seal(plain)
        },
      }),
      'darwin',
    )
    await cipher.keychain!.status()
    const afterFirstProbe = probes
    state.give = true
    const [a, b] = await Promise.all([saveSessionToKeychain(cipher), saveSessionToKeychain(cipher)])
    expect([a, b]).toEqual(['ready', 'ready'])
    expect(probes - afterFirstProbe).toBe(1)
  })

  it('does not count as saved until memory has been moved to disk', async () => {
    const state = { give: false }
    const cipher = createSafeStorageCipher(keychain(state), 'darwin')
    const path = join(tmp.path(), 'credentials.bin')
    await new CredentialVault(cipher, path).save(CREDS)
    state.give = true
    const saving = saveSessionToKeychain(cipher)
    // Checked, but not published: stores still write to memory while the move is under way.
    await cipher.keychain!.retry()
    expect(cipher.keychain!.current()).toBe('refused')
    await saving
    expect(cipher.keychain!.current()).toBe('ready')
  })

  it('writes a value changed during the save, not the older one it started with', async () => {
    const state = { give: false }
    const calls: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const cipher = createSafeStorageCipher(
      keychain(state, {
        encryptStringAsync: async (plain) => {
          if (!state.give) throw new Error('refused')
          calls.push(plain)
          // The first real write waits, so a newer value can arrive in the meantime.
          if (plain === 'old') await gate
          return seal(plain)
        },
      }),
      'darwin',
    )
    const path = join(tmp.path(), 'a.bin')
    await writeEncryptedFile(cipher, path, 'old')
    state.give = true
    const saving = saveSessionToKeychain(cipher)
    await vi.waitFor(() => expect(calls).toContain('old'))
    await writeEncryptedFile(cipher, path, 'new')
    release()
    expect(await saving).toBe('ready')
    expect(calls.at(-1)).toBe('new')
    expect(await readEncryptedFile(cipher, path)).toBe('new')
    expect(cipher.keychain!.memory.size).toBe(0)
  })

  it('does not bring back an entry that was forgotten during the save', async () => {
    const state = { give: false }
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let waiting = false
    const cipher = createSafeStorageCipher(
      keychain(state, {
        encryptStringAsync: async (plain) => {
          if (!state.give) throw new Error('refused')
          if (plain === 'secret') {
            waiting = true
            await gate
          }
          return seal(plain)
        },
      }),
      'darwin',
    )
    const path = join(tmp.path(), 'a.bin')
    await writeEncryptedFile(cipher, path, 'secret')
    state.give = true
    const saving = saveSessionToKeychain(cipher)
    await vi.waitFor(() => expect(waiting).toBe(true))
    await removeFile(path, cipher)
    release()
    await saving
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
