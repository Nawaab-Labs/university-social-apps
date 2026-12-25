import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { PROTOCOL_VERSION } from './protocol/messages.js'

/** The data sets with a published schema, so the only ones a scraper may mark as uploads. */
export const UPLOAD_SETS = ['academics', 'academic_history'] as const
export type UploadSet = (typeof UPLOAD_SETS)[number]

export interface CredentialField {
  key: string
  label: string
  type: 'text' | 'password'
}

export interface ScraperManifest {
  protocol: typeof PROTOCOL_VERSION
  id: string
  name: string
  version: string
  command: string[]
  status: 'stable' | 'draft'
  credentials: CredentialField[]
  stages: string[]
  uploads: UploadSet[]
}

export const MANIFEST_FILE = 'scraper.json'
const MAX_MANIFEST_BYTES = 64 * 1024

export class ManifestError extends Error {
  constructor(message: string) {
    super(`Invalid ${MANIFEST_FILE}: ${message}`)
    this.name = 'ManifestError'
  }
}

type Json = Record<string, unknown>

function fail(message: string): never {
  throw new ManifestError(message)
}

function object(value: unknown, keys: readonly string[], where: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${where} must be an object`)
  const unknown = Object.keys(value).find((key) => !keys.includes(key))
  if (unknown !== undefined) fail(`${where} has an unknown field "${unknown}"`)
  return value as Json
}

function text(value: unknown, where: string, pattern?: RegExp, max = 200): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || value.includes('\0') || (pattern && !pattern.test(value))) {
    fail(`${where} is missing or not valid`)
  }
  return value
}

function list<T>(value: unknown, where: string, min: number, item: (entry: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length < min || value.length > 64) fail(`${where} must be a list of ${min} to 64 entries`)
  return value.map(item)
}

function unique(values: string[], where: string): void {
  if (new Set(values).size !== values.length) fail(`${where} has a repeated entry`)
}

const NAME = /^[a-z][a-z0-9_]{0,63}$/

/** Strict: unknown fields and protocol versions are refused. Paths are checked by `loadManifest`. */
export function parseManifest(value: unknown): ScraperManifest {
  const top = object(value, ['protocol', 'id', 'name', 'version', 'command', 'status', 'credentials', 'stages', 'uploads'], 'the manifest')
  if (top.protocol !== PROTOCOL_VERSION) fail(`protocol must be ${PROTOCOL_VERSION}`)
  const status = top.status === 'stable' || top.status === 'draft' ? top.status : fail('status must be "stable" or "draft"')
  const credentials = list(top.credentials, 'credentials', 0, (entry): CredentialField => {
    const field = object(entry, ['key', 'label', 'type'], 'a credential')
    const type = field.type === 'text' || field.type === 'password' ? field.type : fail('a credential type must be "text" or "password"')
    return { key: text(field.key, 'a credential key', NAME), label: text(field.label, 'a credential label'), type }
  })
  const stages = list(top.stages, 'stages', 1, (entry) => text(entry, 'a stage', NAME))
  const uploads = list(top.uploads, 'uploads', 0, (entry) => UPLOAD_SETS.find((set) => set === entry) ?? fail(`uploads may only list ${UPLOAD_SETS.join(', ')}`))
  unique(credentials.map((field) => field.key), 'credentials')
  unique(stages, 'stages')
  unique(uploads, 'uploads')
  return {
    protocol: PROTOCOL_VERSION,
    id: text(top.id, 'id', /^[a-z0-9][a-z0-9_-]{0,63}$/),
    name: text(top.name, 'name'),
    version: text(top.version, 'version', /^[0-9A-Za-z.+-]+$/, 64),
    command: list(top.command, 'command', 1, (entry) => text(entry, 'a command entry', undefined, 1000)),
    status,
    credentials,
    stages,
    uploads,
  }
}

const isAbsolute = (value: string): boolean => path.posix.isAbsolute(value) || path.win32.isAbsolute(value) || /^[A-Za-z]:/.test(value)

function isInside(folder: string, target: string): boolean {
  const relative = path.relative(folder, target)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/**
 * No command entry may point outside the manifest folder: not as an absolute
 * path, not with `..`, not through a link. A bare first entry ("node",
 * "python3") is a program looked up on PATH.
 */
async function checkCommandPaths(folder: string, command: string[]): Promise<void> {
  const root = await realpath(folder)
  for (const [index, entry] of command.entries()) {
    // `--config=../x` carries its path after the "=".
    const value = entry.startsWith('-') && entry.includes('=') ? entry.slice(entry.indexOf('=') + 1) : entry
    const escapes = () => fail(`command entry ${index + 1} points outside the scraper folder`)
    if (isAbsolute(value)) escapes()
    const normalised = value.replaceAll('\\', '/')
    if (!isInside(root, path.resolve(root, normalised))) escapes()
    // A bare program name is not a file in the folder, even if one shares its name.
    if (index === 0 && !normalised.includes('/')) continue
    const real = await realpath(path.resolve(root, normalised)).catch(() => null)
    if (real !== null && !isInside(root, real)) escapes()
  }
}

export async function loadManifest(folder: string): Promise<ScraperManifest> {
  let json: unknown
  try {
    const bytes = await readFile(path.join(folder, MANIFEST_FILE))
    if (bytes.length > MAX_MANIFEST_BYTES) fail('the file is too large')
    json = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    if (error instanceof ManifestError) throw error
    fail('it could not be read as JSON')
  }
  const manifest = parseManifest(json)
  await checkCommandPaths(folder, manifest.command)
  return manifest
}
