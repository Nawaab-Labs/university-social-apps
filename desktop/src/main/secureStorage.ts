import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { replaceFile } from './fsAtomic'

/**
 * Encryption at rest, with the key held by the operating system.
 *
 * Electron's `safeStorage` encrypts with a key that lives in the OS keychain
 * (macOS Keychain, Windows DPAPI, Linux libsecret or KWallet), so the files we
 * write are useless without the user's login session. On Windows the key is
 * tied to the signed-in Windows account: another account on the same computer,
 * or the same files on another computer, cannot read them. Everything that must
 * not sit in plain text goes through a `Cipher`: the portal credentials, the
 * scraped results, the sign-in and the send history.
 *
 * If the keychain refuses the key (a student clicks Deny on macOS), the app
 * still works for that run: the same stores keep their contents in memory, are
 * never written to disk, and are gone when the app quits (DESK-20).
 */

export interface Cipher {
  /**
   * True when secrets can be kept at all: encrypted on disk (`ready`) or, when the keychain refused access,
   * in memory for this run only (`refused`). False when there is no keychain to ask (`unavailable`), and
   * callers must then refuse to store anything.
   */
  isAvailable(): Promise<boolean>
  encrypt(plain: string): Promise<Buffer>
  /** Rejects if `data` was not produced by this cipher's key or was altered. */
  decrypt(data: Buffer): Promise<string>
  /** Only the real keychain cipher has this. Without it the cipher always persists. */
  readonly keychain?: KeychainControl
}

/**
 * What the keychain let us do:
 *  - `ready`: secrets are encrypted to disk;
 *  - `refused`: the keychain exists but would not give the key (on macOS the student clicked Deny on the
 *    "Safe Storage" prompt), so secrets live in memory for this run and nothing is written;
 *  - `unavailable`: there is no keychain to ask (Linux with only the hard-coded `basic_text` store, or Windows
 *    and Linux when Electron says it cannot encrypt), so nothing can be kept.
 */
export type KeychainStatus = 'ready' | 'refused' | 'unavailable'

export interface KeychainControl {
  /** Asks the keychain once (this is what makes macOS show its prompt) and remembers the answer. */
  status(): Promise<KeychainStatus>
  /** The status once known, or null before the first answer. Synchronous, so a caller can act on it with no gap. */
  current(): KeychainStatus | null
  /**
   * Asks again after a refusal. Only checks: a `ready` answer is not published (`status` and `current`
   * keep saying `refused`) until `commit`, so stores keep writing to memory while it is moved to disk.
   * Calls made while one is under way share it.
   */
  retry(): Promise<KeychainStatus>
  /** Publish the `ready` that the last `retry` found. */
  commit(): void
  /** Secrets for this run only, by the path of the file they would have been written to. Plain text; never written. */
  readonly memory: Map<string, string>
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
  /**
   * The older synchronous calls (deprecated, but their ciphertext is the same). Only tried when the student
   * asks to save after a refusal, because Electron's async encryptor looks the key up once per run, whereas
   * the synchronous one asks the keychain again.
   */
  isEncryptionAvailable?(): boolean
  encryptString?(plain: string): Buffer
  decryptString?(data: Buffer): string
}

const PROBE_TEXT = 'better-university-keychain-probe'

class KeychainCipher implements Cipher {
  private answer: Promise<KeychainStatus> | null = null
  private known: KeychainStatus | null = null
  private retrying: Promise<KeychainStatus> | null = null
  private verified = false
  private driver: 'async' | 'sync' = 'async'
  readonly memory = new Map<string, string>()
  readonly keychain: KeychainControl

  constructor(
    private readonly safeStorage: SafeStorageLike,
    private readonly platform: NodeJS.Platform,
  ) {
    this.keychain = {
      status: () => (this.answer ??= this.probeAsync().then((status) => (this.known = status))),
      current: () => this.known,
      retry: () => (this.retrying ??= this.recheck().finally(() => (this.retrying = null))),
      commit: () => this.commit(),
      memory: this.memory,
    }
  }

  async isAvailable(): Promise<boolean> {
    return (await this.keychain.status()) !== 'unavailable'
  }

  async encrypt(plain: string): Promise<Buffer> {
    if (this.driver === 'sync') return this.safeStorage.encryptString!(plain)
    return this.safeStorage.encryptStringAsync(plain)
  }

  async decrypt(data: Buffer): Promise<string> {
    if (this.driver === 'sync') return this.safeStorage.decryptString!(data)
    const first = await this.safeStorage.decryptStringAsync(data)
    // The key moved on: the second call returns the text under the new key.
    return first.shouldReEncrypt ? (await this.safeStorage.decryptStringAsync(data)).result : first.result
  }

  /**
   * What Electron does when the macOS prompt is denied (read from Electron 45 and Chromium's os_crypt_async,
   * not yet seen on a real Mac): the key lookup comes back empty, `isAsyncEncryptionAvailable()` still
   * resolves true, and `encryptStringAsync` / `decryptStringAsync` then reject. So availability alone proves
   * nothing: encrypt and decrypt a throwaway string, and treat a failure as a refusal. A resolved `false`
   * on macOS can only mean the same, since every Mac has a keychain.
   */
  private async probeAsync(): Promise<KeychainStatus> {
    if (this.platform === 'linux' && this.safeStorage.getSelectedStorageBackend?.() === 'basic_text') return 'unavailable'
    const available = await this.safeStorage.isAsyncEncryptionAvailable().catch(() => false)
    if (!available) return this.platform === 'darwin' ? 'refused' : 'unavailable'
    try {
      this.driver = 'async'
      const sealed = await this.safeStorage.encryptStringAsync(PROBE_TEXT)
      return (await this.decrypt(sealed)) === PROBE_TEXT ? 'ready' : 'refused'
    } catch {
      return 'refused'
    }
  }

  private async probeSync(): Promise<boolean> {
    const { isEncryptionAvailable, encryptString, decryptString } = this.safeStorage
    if (!isEncryptionAvailable || !encryptString || !decryptString) return false
    try {
      if (!this.safeStorage.isEncryptionAvailable!()) return false
      this.driver = 'sync'
      return this.safeStorage.decryptString!(this.safeStorage.encryptString!(PROBE_TEXT)) === PROBE_TEXT
    } catch {
      return false
    }
  }

  private async recheck(): Promise<KeychainStatus> {
    const before = await this.keychain.status()
    if (before !== 'refused') return before
    const viaAsync = await this.probeAsync()
    if (viaAsync === 'ready' || (await this.probeSync())) {
      this.verified = true
      return 'ready'
    }
    this.driver = 'async'
    if (viaAsync === 'unavailable') this.settle('unavailable')
    return viaAsync === 'unavailable' ? 'unavailable' : 'refused'
  }

  private settle(status: KeychainStatus): void {
    this.known = status
    this.answer = Promise.resolve(status)
  }

  private commit(): void {
    if (!this.verified) return
    this.verified = false
    this.settle('ready')
  }
}

export function createSafeStorageCipher(
  safeStorage: SafeStorageLike,
  platform: NodeJS.Platform = process.platform,
): Cipher {
  return new KeychainCipher(safeStorage, platform)
}

/**
 * The memory to use instead of the disk, only while the keychain has refused access. Synchronous on
 * purpose: callers ask `status()` first (so the keychain has answered once) and then act with no
 * `await` in between, so the answer cannot change under them while "Save my details" moves memory to disk.
 */
function memoryNow(cipher: Cipher): Map<string, string> | null {
  const keychain = cipher.keychain
  return keychain && keychain.current() === 'refused' ? keychain.memory : null
}

/** Encrypt `text` and replace the file atomically, readable by the owner only. */
async function writeSealedFile(cipher: Cipher, filePath: string, text: string): Promise<void> {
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

/** Write `text` encrypted, atomically, readable by the owner only. */
export async function writeEncryptedFile(cipher: Cipher, filePath: string, text: string): Promise<void> {
  if (!(await cipher.isAvailable())) throw new SecureStorageUnavailableError()
  // Refused keychain: keep it for this run only. Nothing secret goes to disk unencrypted, or encrypted
  // with a key that would die with the process.
  const memory = memoryNow(cipher)
  if (memory) {
    memory.set(filePath, text)
    return
  }
  await writeSealedFile(cipher, filePath, text)
}

/** Read and decrypt. Resolves to null when the file does not exist. */
export async function readEncryptedFile(cipher: Cipher, filePath: string): Promise<string | null> {
  await cipher.keychain?.status()
  const memory = memoryNow(cipher)
  // A file from an earlier run stays on disk, locked, until the keychain lets us read it.
  if (memory) return memory.get(filePath) ?? null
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

/** Remove the file and, if a cipher is given, whatever this run holds in memory for it. */
export async function removeFile(filePath: string, cipher?: Cipher): Promise<void> {
  cipher?.keychain?.memory.delete(filePath)
  await rm(filePath, { force: true })
}

/**
 * "Save my details": ask the keychain again and, if it now agrees, write what this run holds in memory to
 * disk, encrypted. Resolves to the keychain's status; on anything but `ready` nothing has changed.
 *
 * Stores keep writing to memory until the very end, so a value changed while this runs is written again
 * (each entry is read just before it is written, and passes repeat until nothing differs from what is on
 * disk), and an entry forgotten meanwhile is not brought back. Only then does memory empty and the
 * keychain count as ready, with no `await` between the last check and that switch.
 */
export async function saveSessionToKeychain(cipher: Cipher): Promise<KeychainStatus> {
  const keychain = cipher.keychain
  if (!keychain) return (await cipher.isAvailable()) ? 'ready' : 'unavailable'
  const status = await keychain.retry()
  if (status !== 'ready') return status
  const written = new Map<string, string>()
  for (;;) {
    const pending = [...keychain.memory.keys()].filter((filePath) => keychain.memory.get(filePath) !== written.get(filePath))
    if (pending.length === 0) break
    for (const filePath of pending) {
      const text = keychain.memory.get(filePath)
      if (text === undefined) continue
      await writeSealedFile(cipher, filePath, text)
      written.set(filePath, text)
      // Forgotten while it was being written: do not bring it back.
      if (!keychain.memory.has(filePath)) await rm(filePath, { force: true })
    }
  }
  keychain.memory.clear()
  keychain.commit()
  return status
}
