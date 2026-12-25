import { readdir } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { CredentialField } from '@university-social/scraper-host'
import { readEncryptedFile, removeFile, SecureStorageDecryptError, writeEncryptedFile, type Cipher } from '../secureStorage'

/**
 * Saved details and results of scrapers other than the bundled MSRIT one, one
 * encrypted file of each per scraper. MSRIT keeps its own files
 * (`credentials.bin`, `results.bin`), and only those are ever sent anywhere.
 */

const KEY = /^(college|folder)-[a-z0-9][a-z0-9_-]{0,79}$/
const SET_NAME = /^[a-z][a-z0-9_]{0,63}$/
const MAX_SETS = 32
const MAX_VALUE_CHARS = 200
const CREDENTIALS = 'credentials.bin'
const RESULTS = 'results.bin'

export type StoredSets = Record<string, { saved_at: string; value: unknown }>

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The values, only if they are exactly the manifest's fields and each is a plain line of text. */
function fieldValues(fields: readonly CredentialField[], input: unknown): Record<string, string> | null {
  if (!isObject(input) || Object.keys(input).length !== fields.length) return null
  const values: Record<string, string> = {}
  for (const { key } of fields) {
    const value = Object.hasOwn(input, key) ? input[key] : undefined
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_VALUE_CHARS || /\p{C}/u.test(value)) return null
    values[key] = value
  }
  return values
}

export class ScraperData {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly cipher: Cipher,
    private readonly root: string,
  ) {}

  private file(key: string, name: string): string {
    if (!KEY.test(key)) throw new TypeError('Not a scraper key.')
    return join(this.root, key, name)
  }

  /** The file's contents, only if they were saved for this same scraper. */
  private async read(key: string, name: string): Promise<Record<string, unknown> | null> {
    const file = this.file(key, name)
    try {
      const text = await readEncryptedFile(this.cipher, file)
      const parsed: unknown = text === null ? null : JSON.parse(text)
      return isObject(parsed) && parsed.v === 1 && parsed.key === key ? parsed : null
    } catch (error) {
      if (error instanceof SecureStorageDecryptError || error instanceof SyntaxError) return null
      throw error
    }
  }

  async credentials(key: string, fields: readonly CredentialField[]): Promise<Record<string, string> | null> {
    const stored = await this.read(key, CREDENTIALS)
    return stored ? fieldValues(fields, stored.values) : null
  }

  async saveCredentials(key: string, fields: readonly CredentialField[], input: unknown): Promise<boolean> {
    const file = this.file(key, CREDENTIALS)
    const values = fieldValues(fields, input)
    if (!values) return false
    await writeEncryptedFile(this.cipher, file, JSON.stringify({ v: 1, key, values }))
    return true
  }

  clearCredentials(key: string): Promise<void> {
    return removeFile(this.file(key, CREDENTIALS), this.cipher)
  }

  async saveResults(key: string, datasets: Record<string, unknown>): Promise<void> {
    const file = this.file(key, RESULTS)
    const entries = Object.entries(datasets).filter(([name]) => SET_NAME.test(name))
    const run = this.queue.then(async () => {
      const saved_at = new Date().toISOString()
      const merged = Object.fromEntries([...Object.entries(await this.loadResults(key)), ...entries.map(([name, value]) => [name, { saved_at, value }] as const)])
      const kept = Object.fromEntries(Object.entries(merged).slice(-MAX_SETS))
      await writeEncryptedFile(this.cipher, file, JSON.stringify({ v: 1, key, datasets: kept }))
    })
    this.queue = run.catch(() => undefined)
    return run
  }

  async loadResults(key: string): Promise<StoredSets> {
    const stored = await this.read(key, RESULTS)
    return isObject(stored?.datasets) ? (stored.datasets as StoredSets) : {}
  }

  clearResults(key: string): Promise<void> {
    return removeFile(this.file(key, RESULTS), this.cipher)
  }

  clearAllCredentials(): Promise<void> {
    return this.clearAll(CREDENTIALS)
  }

  clearAllResults(): Promise<void> {
    return this.clearAll(RESULTS)
  }

  /** Both what is on disk and what is only in memory because the keychain refused. */
  private async clearAll(name: string): Promise<void> {
    await this.queue
    const keys = new Set<string>()
    try {
      for (const entry of await readdir(this.root)) keys.add(entry)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    for (const file of this.cipher.keychain?.memory.keys() ?? []) {
      if (file.startsWith(`${this.root}${sep}`)) keys.add(file.slice(this.root.length + 1).split(sep)[0]!)
    }
    for (const key of keys) if (KEY.test(key)) await removeFile(this.file(key, name), this.cipher)
  }
}
