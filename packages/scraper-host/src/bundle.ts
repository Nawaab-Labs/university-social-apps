import { gunzipSync, gzipSync } from 'node:zlib'
import { lstat, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { loadManifest, MANIFEST_FILE } from './manifest.js'

const MiB = 1024 * 1024

/** Hard limits for a release file, checked when packing and again when unpacking. */
export const BUNDLE_LIMITS = {
  compressedBytes: 32 * MiB,
  unpackedBytes: 128 * MiB,
  files: 8000,
  pathChars: 240,
}

const FORMAT = 'university-social-scraper'
const VERSION = 1

export class BundleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BundleError'
  }
}

export interface BundleFile {
  path: string
  data: Buffer
}

const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i
// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\\:\u0000-\u001f\u007f]/

/** True for a relative path that is safe to write on any system: `/` separators, no tricks. */
export function isSafeBundlePath(p: string): boolean {
  if (typeof p !== 'string' || p.length === 0 || p.length > BUNDLE_LIMITS.pathChars) return false
  if (BAD_CHARS.test(p)) return false
  return p.split('/').every((segment) => {
    if (segment === '' || segment === '.' || segment === '..') return false
    if (segment.endsWith('.') || segment.endsWith(' ')) return false
    const stem = (segment.split('.')[0] ?? '').trimEnd()
    return !RESERVED_NAME.test(stem)
  })
}

/** Checks paths, case clashes, file-vs-folder clashes and the count and size limits. */
function checkLayout(files: readonly BundleFile[]): void {
  if (files.length > BUNDLE_LIMITS.files) throw new BundleError('the bundle has too many files')
  const lowered = new Set<string>()
  let total = 0
  for (const file of files) {
    if (!isSafeBundlePath(file.path)) throw new BundleError('the bundle has an unsafe file path')
    const key = file.path.toLowerCase()
    if (lowered.has(key)) throw new BundleError('the bundle has two paths that differ only by case')
    lowered.add(key)
    total += file.data.length
    if (total > BUNDLE_LIMITS.unpackedBytes) throw new BundleError('the bundle is too large when unpacked')
  }
  for (const key of lowered) {
    const parts = key.split('/')
    for (let end = 1; end < parts.length; end += 1) {
      if (lowered.has(parts.slice(0, end).join('/'))) throw new BundleError('the bundle has a path that is also a folder')
    }
  }
}

/** Same files in, same bytes out: sorted, fixed gzip level, and no system-specific header byte. */
export function encodeBundle(files: readonly BundleFile[]): Buffer {
  checkLayout(files)
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const json = JSON.stringify({
    format: FORMAT,
    version: VERSION,
    files: sorted.map((file) => [file.path, file.data.toString('base64')]),
  })
  const out = gzipSync(Buffer.from(json, 'utf8'), { level: 9 })
  // Byte 9 is the "OS" field; 255 means unknown, so every system writes the same bytes.
  out[9] = 255
  if (out.length > BUNDLE_LIMITS.compressedBytes) throw new BundleError('the bundle is too large when compressed')
  return out
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The input is untrusted: every limit and shape is checked, and errors never include file contents. */
export function decodeBundle(bytes: Buffer): BundleFile[] {
  if (bytes.length > BUNDLE_LIMITS.compressedBytes) throw new BundleError('the bundle is too large when compressed')
  let json: unknown
  try {
    const raw = gunzipSync(bytes, { maxOutputLength: Math.floor((BUNDLE_LIMITS.unpackedBytes * 4) / 3) + 4 * MiB })
    json = JSON.parse(raw.toString('utf8'))
  } catch {
    throw new BundleError('the bundle could not be unpacked or is not JSON')
  }
  if (!isPlainObject(json)) throw new BundleError('the bundle has the wrong shape')
  const keys = Object.keys(json)
  if (keys.length !== 3 || !['format', 'version', 'files'].every((key) => keys.includes(key))) {
    throw new BundleError('the bundle has extra or missing fields')
  }
  if (json.format !== FORMAT || json.version !== VERSION) throw new BundleError('the bundle format or version is not supported')
  const entries = json.files
  if (!Array.isArray(entries)) throw new BundleError('the bundle file list is not a list')
  if (entries.length > BUNDLE_LIMITS.files) throw new BundleError('the bundle has too many files')
  const files: BundleFile[] = []
  let total = 0
  for (const entry of entries as unknown[]) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') {
      throw new BundleError('a bundle entry is not a pair of strings')
    }
    const data = Buffer.from(entry[1], 'base64')
    if (data.toString('base64') !== entry[1]) throw new BundleError('a bundle entry is not canonical base64')
    total += data.length
    if (total > BUNDLE_LIMITS.unpackedBytes) throw new BundleError('the bundle is too large when unpacked')
    files.push({ path: entry[0], data })
  }
  checkLayout(files)
  return files
}

const GLOB_CHARS = /[*?[{!]/

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'

async function readJson(file: string, what: string): Promise<unknown> {
  try {
    return JSON.parse((await readFile(file)).toString('utf8'))
  } catch {
    throw new BundleError(`${what} is missing or is not valid JSON`)
  }
}

/** Collects the files of a release, refusing links and anything outside the limits. */
class Collector {
  readonly files = new Map<string, Buffer>()
  private total = 0

  constructor(private readonly folder: string) {}

  private absolute(rel: string): string {
    return path.join(this.folder, ...rel.split('/'))
  }

  /** Adds a file or, for a folder, everything in it. Returns false if it does not exist. */
  async add(rel: string, skipNestedModules: boolean): Promise<boolean> {
    if (!isSafeBundlePath(rel)) throw new BundleError(`"${rel.slice(0, 100)}" is not a safe path`)
    const abs = this.absolute(rel)
    const info = await lstat(abs).catch((error: unknown) => {
      if (isMissing(error)) return null
      throw error
    })
    if (info === null) return false
    if (info.isSymbolicLink()) throw new BundleError(`"${rel}" is a symbolic link, which a release cannot hold`)
    if (info.isDirectory()) {
      const names = (await readdir(abs)).sort()
      for (const name of names) {
        if (name.startsWith('.') || name === '.bin') continue
        if (skipNestedModules && name === 'node_modules') continue
        await this.add(`${rel}/${name}`, skipNestedModules)
      }
      return true
    }
    if (!info.isFile()) throw new BundleError(`"${rel}" is not a regular file`)
    if (this.files.has(rel)) return true
    this.total += info.size
    if (this.total > BUNDLE_LIMITS.unpackedBytes) throw new BundleError('the scraper is too large to pack')
    if (this.files.size >= BUNDLE_LIMITS.files) throw new BundleError('the scraper has too many files')
    this.files.set(rel, await readFile(abs))
    return true
  }
}

function hasKeys(value: unknown): boolean {
  return isPlainObject(value) && Object.keys(value).length > 0
}

/** Reads a scraper folder and returns the files of its release. */
export async function packScraper(folder: string): Promise<BundleFile[]> {
  const manifest = await loadManifest(folder)
  if (manifest.command[0] !== 'node') throw new BundleError('the command must start with "node"')

  const pkg = await readJson(path.join(folder, 'package.json'), 'package.json')
  if (!isPlainObject(pkg)) throw new BundleError('package.json must be an object')
  if (!Array.isArray(pkg.files)) throw new BundleError('package.json needs a "files" list')

  const collector = new Collector(folder)
  await collector.add(MANIFEST_FILE, false)
  await collector.add('package.json', false)
  await collector.add('LICENSE', false)

  for (const entry of pkg.files as unknown[]) {
    if (typeof entry !== 'string') throw new BundleError('every "files" entry must be a string')
    if (GLOB_CHARS.test(entry)) throw new BundleError(`the "files" entry "${entry.slice(0, 100)}" uses glob characters, which are not supported`)
    const rel = entry.endsWith('/') ? entry.slice(0, -1) : entry
    if (!(await collector.add(rel, false))) throw new BundleError(`the "files" entry "${rel.slice(0, 100)}" does not exist`)
  }

  if (hasKeys(pkg.dependencies) || hasKeys(pkg.optionalDependencies)) {
    const lock = await readJson(path.join(folder, 'package-lock.json'), 'package-lock.json')
    if (!isPlainObject(lock) || (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) || !isPlainObject(lock.packages)) {
      throw new BundleError('package-lock.json (lockfileVersion 2 or 3) is required')
    }
    for (const [key, value] of Object.entries(lock.packages)) {
      if (!key.startsWith('node_modules/')) continue
      const entry = isPlainObject(value) ? value : {}
      if (entry.dev === true) continue
      const found = await collector.add(key, true)
      if (!found && entry.optional !== true && entry.devOptional !== true) {
        throw new BundleError(`"${key}" is missing: run npm ci first`)
      }
    }
  }

  const command1 = manifest.command[1]
  const target = command1 === undefined ? '' : path.posix.normalize(command1.replaceAll('\\', '/'))
  if (!collector.files.has(target)) throw new BundleError('the script in command[1] is not among the packed files')

  return [...collector.files].map(([filePath, data]) => ({ path: filePath, data }))
}
