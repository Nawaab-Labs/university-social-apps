import { readEncryptedFile, removeFile, writeEncryptedFile, type Cipher } from './secureStorage'

/**
 * The student's portal USN and password, kept encrypted with a key from the OS
 * keychain (see secureStorage.ts). This module never logs and never puts a
 * value into an error message.
 */

export interface PortalCredentials {
  usn: string
  password: string
}

export class InvalidCredentialsError extends Error {
  constructor(readonly field: 'usn' | 'password') {
    super(`The ${field} is not valid.`)
    this.name = 'InvalidCredentialsError'
  }
}

const MAX_USN = 32
const MAX_PASSWORD = 256

/** Trims the USN and checks both fields. Throws `InvalidCredentialsError`. */
export function normalizeCredentials(input: unknown): PortalCredentials {
  const { usn, password } = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  if (typeof usn !== 'string') throw new InvalidCredentialsError('usn')
  const cleanUsn = usn.trim()
  if (cleanUsn.length === 0 || cleanUsn.length > MAX_USN || /[\s\p{C}]/u.test(cleanUsn)) {
    throw new InvalidCredentialsError('usn')
  }
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD) {
    throw new InvalidCredentialsError('password')
  }
  return { usn: cleanUsn, password }
}

export class CredentialVault {
  constructor(
    private readonly cipher: Cipher,
    private readonly filePath: string,
  ) {}

  async save(input: unknown): Promise<void> {
    const credentials = normalizeCredentials(input)
    await writeEncryptedFile(this.cipher, this.filePath, JSON.stringify(credentials))
  }

  /** For the scraper in the main process only. Never send this to a window. */
  async load(): Promise<PortalCredentials | null> {
    const text = await readEncryptedFile(this.cipher, this.filePath)
    if (text === null) return null
    return normalizeCredentials(JSON.parse(text))
  }

  /** What a window may know: whether something is saved, and the USN, never the password. */
  async status(): Promise<{ saved: false } | { saved: true; usn: string }> {
    const credentials = await this.load()
    return credentials ? { saved: true, usn: credentials.usn } : { saved: false }
  }

  clear(): Promise<void> {
    return removeFile(this.filePath)
  }
}
