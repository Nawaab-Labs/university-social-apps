import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { replaceFile } from './fsAtomic'

/**
 * Encryption at rest, with the key held by the operating system.
 *
 * Electron's `safeStorage` encrypts with a key that lives in the OS keychain
 * (macOS Keychain, Windows DPAPI, Linux libsecret or KWallet). On Windows the
 * key is tied to the signed-in Windows account: another account on the same
 * computer, or the same files on another computer, cannot read them, so the files we
 * write are useless without the user's login session. Everything that must not
 * sit in plain text goes through a `Cipher`: the portal credentials and the
 * scraped results.
 */

export interface Cipher {
  /** False when the OS cannot protect secrets; callers must then refuse to store them. */
  isAvailable(): Promise<boolean>
  encrypt(plain: string): Promise<Buffer>
  /** Rejects if `data` was not produced by this cipher's key or was altered. */
  decrypt(data: Buffer): Promise<string>
}

export class SecureStorageUnavailableError extends Error {
  constructor() {
    super('The operating system keychain is not available, so nothing can be stored securely.')
    this.name = 'SecureStorageUnavailableError'
  }
}

export class SecureStorageDecryptError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('Stored data could not be decrypted. It may belong to another user or an earlier keychain.', options)
    this.name = 'SecureStorageDecryptError'
  }
}

/** The part of Electron's `safeStorage` we use, so tests can hand in a fake. */
export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(plain: string): Promise<Buffer>
  decryptStringAsync(data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
  /** Linux only; `basic_text` means a hard-coded password, which is not protection. */
  getSelectedStorageBackend?(): string
}

export function createSafeStorageCipher(
  safeStorage: SafeStorageLike,
  platform: NodeJS.Platform = process.platform,
): Cipher {
  return {
    async isAvailable() {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return false
      if (platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text') return false
      return true
    },
    encrypt: (plain) => safeStorage.encryptStringAsync(plain),
    async decrypt(data) {
      const first = await safeStorage.decryptStringAsync(data)
      // The key moved on: the second call returns the text under the new key.
      return first.shouldReEncrypt ? (await safeStorage.decryptStringAsync(data)).result : first.result
    },
  }
}

/** Write `text` encrypted, atomically, readable by the owner only. */
export async function writeEncryptedFile(cipher: Cipher, filePath: string, text: string): Promise<void> {
  if (!(await cipher.isAvailable())) throw new SecureStorageUnavailableError()
  const encrypted = await cipher.encrypt(text)
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.${process.pid}.tmp`
  try {
    await writeFile(tempPath, encrypted, { mode: 0o600 })
    await replaceFile(tempPath, filePath)
  } catch (error) {
    await rm(tempPath, { force: true })
    throw error
  }
}

/** Read and decrypt. Resolves to null when the file does not exist. */
export async function readEncryptedFile(cipher: Cipher, filePath: string): Promise<string | null> {
  let data: Buffer
  try {
    data = await readFile(filePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  if (!(await cipher.isAvailable())) throw new SecureStorageUnavailableError()
  try {
    return await cipher.decrypt(data)
  } catch (error) {
    throw new SecureStorageDecryptError({ cause: error })
  }
}

export async function removeFile(filePath: string): Promise<void> {
  await rm(filePath, { force: true })
}
