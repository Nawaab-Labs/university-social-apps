import { readEncryptedFile, removeFile, writeEncryptedFile, type Cipher } from './secureStorage'

/**
 * The student's portal sign-in details: USN, date of birth and the portal's
 * second factor (what the library logs in with). Kept encrypted with a key
 * from the OS keychain (see secureStorage.ts). This module never logs and
 * never puts a value into an error message.
 */

export const SECOND_FACTOR_TYPES = ['father_mobile', 'mother_mobile', 'abc_id'] as const
export type SecondFactorType = (typeof SECOND_FACTOR_TYPES)[number]

export interface PortalCredentials {
  usn: string
  dob: { dd: string; mm: string; yyyy: string }
  secondFactor: { type: SecondFactorType; value: string }
}

export type CredentialField = 'usn' | 'dob' | 'secondFactor'

export class InvalidCredentialsError extends Error {
  constructor(readonly field: CredentialField) {
    super(`The ${field} is not valid.`)
    this.name = 'InvalidCredentialsError'
  }
}

// The same shape the library accepts (MSRIT USNs look like 1MS00XX000).
const USN_PATTERN = /^\d[A-Z]{2}\d{2}[A-Z]+\d+(-T)?$/
const MAX_USN = 32
const MAX_SECOND_FACTOR_DIGITS = 12

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

/** A real calendar date, a plausible birth year. */
function isPlausibleDate(dd: string, mm: string, yyyy: string, now: Date): boolean {
  const day = Number(dd)
  const month = Number(mm)
  const year = Number(yyyy)
  if (year < 1950 || year > now.getFullYear()) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** Checks every field and returns a clean copy. Throws `InvalidCredentialsError` naming the field, never a value. */
export function normalizeCredentials(input: unknown, now: Date = new Date()): PortalCredentials {
  const { usn, dob, secondFactor } = asRecord(input)
  if (typeof usn !== 'string') throw new InvalidCredentialsError('usn')
  const cleanUsn = usn.trim().toUpperCase()
  if (cleanUsn.length > MAX_USN || !USN_PATTERN.test(cleanUsn)) throw new InvalidCredentialsError('usn')

  const dobRecord = asRecord(dob)
  const dd = String(dobRecord['dd'] ?? '').padStart(2, '0')
  const mm = String(dobRecord['mm'] ?? '').padStart(2, '0')
  const yyyy = String(dobRecord['yyyy'] ?? '')
  if (!/^\d{2}$/.test(dd) || !/^\d{2}$/.test(mm) || !/^\d{4}$/.test(yyyy) || !isPlausibleDate(dd, mm, yyyy, now)) {
    throw new InvalidCredentialsError('dob')
  }

  const factor = asRecord(secondFactor)
  const type = factor['type']
  const value = factor['value']
  if (typeof type !== 'string' || !(SECOND_FACTOR_TYPES as readonly string[]).includes(type)) {
    throw new InvalidCredentialsError('secondFactor')
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value) || value.length > MAX_SECOND_FACTOR_DIGITS) {
    throw new InvalidCredentialsError('secondFactor')
  }
  return {
    usn: cleanUsn,
    dob: { dd, mm, yyyy },
    secondFactor: { type: type as SecondFactorType, value },
  }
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

  /**
   * For the scraper in the main process only. Never send this to a window.
   * A file from an older version (USN and password, before DESK-08) or one
   * that does not parse counts as "nothing saved", so the student is just asked again.
   */
  async load(): Promise<PortalCredentials | null> {
    const text = await readEncryptedFile(this.cipher, this.filePath)
    if (text === null) return null
    try {
      return normalizeCredentials(JSON.parse(text))
    } catch (error) {
      if (error instanceof InvalidCredentialsError || error instanceof SyntaxError) return null
      throw error
    }
  }

  /** What a window may know: whether something is saved, and the USN, never the password. */
  async status(): Promise<{ saved: false } | { saved: true; usn: string }> {
    const credentials = await this.load()
    return credentials ? { saved: true, usn: credentials.usn } : { saved: false }
  }

  clear(): Promise<void> {
    return removeFile(this.filePath, this.cipher)
  }
}
