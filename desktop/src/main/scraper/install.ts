import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { BUNDLE_LIMITS, BundleError, decodeBundle, loadManifest } from '@university-social/scraper-host'
import { replaceFile } from '../fsAtomic'
import type { CatalogueEntry, CatalogueRelease } from './catalogue'

export type InstallErrorCode =
  | 'not_ready'
  | 'busy'
  | 'download'
  | 'redirect'
  | 'size'
  | 'hash'
  | 'unsafe'
  | 'manifest'
  | 'cancelled'
  | 'timeout'
  | 'disk'

/** The message is only the code, so no url or downloaded content can leak through it. */
export class InstallError extends Error {
  constructor(readonly code: InstallErrorCode) {
    super(code)
    this.name = 'InstallError'
  }
}

export type InstallState = 'not_ready' | 'not_installed' | 'installed' | 'update'

export interface InstallerDeps {
  root: string
  catalogue: readonly CatalogueEntry[]
  fetch: (url: string, init: RequestInit) => Promise<Response>
  /** How long a whole install may take. Default 5 minutes. */
  timeoutMs?: number
}

export interface InstallOptions {
  signal?: AbortSignal
  onProgress?: (received: number, total: number) => void
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000
const MAX_REDIRECTS = 3
const REDIRECT_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'])
const ARCHIVE = 'release.gz'
const FILES = 'files'

const sha256Of = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const randomName = (prefix: string): string => `${prefix}${randomBytes(8).toString('hex')}`
const inFolder = (folder: string, relative: string): string => path.join(folder, ...relative.split('/'))

function isPinned(release: CatalogueRelease): boolean {
  return Number.isSafeInteger(release.size) && release.size > 0 && release.size <= BUNDLE_LIMITS.compressedBytes && /^[0-9a-f]{64}$/.test(release.sha256)
}

/** The catalogue url must be a plain GitHub release download of the entry's own repository. */
function checkCatalogueUrl(entry: CatalogueEntry, release: CatalogueRelease): URL {
  let url: URL
  try {
    url = new URL(release.url)
  } catch {
    throw new InstallError('download')
  }
  const parts = url.pathname.split('/')
  const [empty, owner, repo, releases, download, tag, file] = parts
  const bad =
    release.url.includes('?') ||
    release.url.includes('#') ||
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    parts.length !== 7 ||
    empty !== '' ||
    `${owner}/${repo}` !== entry.repository ||
    releases !== 'releases' ||
    download !== 'download' ||
    !tag ||
    !file
  if (bad) throw new InstallError('download')
  return url
}

function checkRedirectTarget(url: URL): void {
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '' || !REDIRECT_HOSTS.has(url.hostname)) {
    throw new InstallError('redirect')
  }
}

/** Read the archive only if it is a regular file with the pinned size and sha256. */
async function readPinned(file: string, release: CatalogueRelease): Promise<Buffer | null> {
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.size !== release.size) return null
    const bytes = await readFile(file)
    return bytes.length === release.size && sha256Of(bytes) === release.sha256 ? bytes : null
  } catch {
    return null
  }
}

/** Every file under `folder` with its bytes, or null if there is a link or anything but files and folders. */
async function readTree(folder: string): Promise<Map<string, Buffer> | null> {
  const found = new Map<string, Buffer>()
  const walk = async (dir: string, prefix: string): Promise<boolean> => {
    for (const name of await readdir(dir)) {
      const full = path.join(dir, name)
      const relative = prefix === '' ? name : `${prefix}/${name}`
      const info = await lstat(full)
      if (info.isDirectory()) {
        if (!(await walk(full, relative))) return false
      } else if (info.isFile()) {
        if (found.size >= BUNDLE_LIMITS.files) return false
        found.set(relative, await readFile(full))
      } else {
        return false
      }
    }
    return true
  }
  return (await walk(folder, '')) ? found : null
}

export class ScraperInstaller {
  private busy = false

  constructor(private readonly deps: InstallerDeps) {}

  entry(id: string): CatalogueEntry | undefined {
    return this.deps.catalogue.find((entry) => entry.id === id)
  }

  private folder(entry: CatalogueEntry): string {
    return path.join(this.deps.root, entry.id)
  }

  /** Where an installed scraper's files are. Run nothing from here without `verify`. */
  filesDir(id: string): string {
    const entry = this.entry(id)
    if (!entry) throw new InstallError('not_ready')
    return path.join(this.folder(entry), FILES)
  }

  async state(id: string): Promise<InstallState> {
    const entry = this.entry(id)
    if (!entry?.release) return 'not_ready'
    const bytes = await readPinned(path.join(this.folder(entry), ARCHIVE), entry.release)
    if (bytes) return 'installed'
    return (await this.hasFiles(id)) ? 'update' : 'not_installed'
  }

  async hasFiles(id: string): Promise<boolean> {
    const entry = this.entry(id)
    if (!entry) return false
    try {
      await lstat(this.folder(entry))
      return true
    } catch {
      return false
    }
  }

  /** Install, update or repair. Either the new version is fully in place or the old one is untouched. */
  async install(id: string, options: InstallOptions = {}): Promise<void> {
    const entry = this.entry(id)
    const release = entry?.release
    if (!entry || !release) throw new InstallError('not_ready')
    if (this.busy) throw new InstallError('busy')
    this.busy = true
    const timeout = AbortSignal.timeout(this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    const temp = path.join(this.deps.root, randomName('.tmp-'))
    try {
      const url = checkCatalogueUrl(entry, release)
      if (!isPinned(release)) throw new InstallError(Number.isSafeInteger(release.size) && release.size > 0 && release.size <= BUNDLE_LIMITS.compressedBytes ? 'hash' : 'size')
      await mkdir(this.deps.root, { recursive: true })
      await this.clearLeftovers()
      signal.throwIfAborted()
      const bytes = await this.download(url, release, signal, options.onProgress)
      if (sha256Of(bytes) !== release.sha256) throw new InstallError('hash')
      signal.throwIfAborted()
      await this.unpack(entry, release, bytes, temp, signal)
      signal.throwIfAborted()
      await this.swap(entry, temp)
    } catch (error) {
      throw this.describe(error, signal, options.signal)
    } finally {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined)
      this.busy = false
    }
  }

  /** The folder to run, only if everything on disk still matches the pinned release. */
  async verify(id: string): Promise<string | null> {
    const entry = this.entry(id)
    if (!entry?.release) return null
    try {
      const folder = this.folder(entry)
      const files = path.join(folder, FILES)
      for (const dir of [folder, files]) {
        if (!(await lstat(dir)).isDirectory()) return null
      }
      const archive = await readPinned(path.join(folder, ARCHIVE), entry.release)
      if (!archive) return null
      const expected = decodeBundle(archive)
      const actual = await readTree(files)
      if (!actual || actual.size !== expected.length) return null
      for (const file of expected) {
        const bytes = actual.get(file.path)
        if (!bytes || !bytes.equals(file.data)) return null
      }
      const manifest = await loadManifest(files)
      const problem = this.manifestProblem(entry, entry.release, manifest, new Set(expected.map((file) => file.path)))
      return problem ? null : files
    } catch {
      return null
    }
  }

  async remove(id: string): Promise<void> {
    const entry = this.entry(id)
    if (!entry) throw new InstallError('not_ready')
    if (this.busy) throw new InstallError('busy')
    this.busy = true
    try {
      await rm(this.folder(entry), { recursive: true, force: true })
    } finally {
      this.busy = false
    }
  }

  /** Turn any failure into an InstallError that carries only a code. */
  private describe(error: unknown, signal: AbortSignal, user: AbortSignal | undefined): InstallError {
    if (signal.aborted) return new InstallError(user?.aborted ? 'cancelled' : 'timeout')
    if (error instanceof InstallError) return error
    // Anything else came from writing or moving files on this computer.
    return new InstallError(error instanceof BundleError ? 'unsafe' : 'disk')
  }

  private async clearLeftovers(): Promise<void> {
    for (const name of await readdir(this.deps.root)) {
      if (name.startsWith('.tmp-') || name.startsWith('.old-')) {
        await rm(path.join(this.deps.root, name), { recursive: true, force: true })
      }
    }
  }

  /** Fetch with manual redirects and return exactly `release.size` bytes. */
  private async download(first: URL, release: CatalogueRelease, signal: AbortSignal, onProgress?: (received: number, total: number) => void): Promise<Buffer> {
    let url = first
    let res: Response | undefined
    for (let hop = 0; ; hop += 1) {
      try {
        res = await this.deps.fetch(url.href, {
          method: 'GET',
          redirect: 'manual',
          credentials: 'omit',
          headers: { accept: 'application/octet-stream' },
          signal,
        })
      } catch {
        if (signal.aborted) throw signal.reason
        throw new InstallError('download')
      }
      if (res.type === 'opaqueredirect') throw new InstallError('redirect')
      if (res.status < 300 || res.status >= 400) break
      const location = res.headers.get('location')
      await res.body?.cancel().catch(() => undefined)
      if (!location || hop >= MAX_REDIRECTS) throw new InstallError('redirect')
      try {
        url = new URL(location, url)
      } catch {
        throw new InstallError('redirect')
      }
      checkRedirectTarget(url)
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined)
      throw new InstallError('download')
    }
    const length = res.headers.get('content-length')
    if (length !== null && (!/^\d+$/.test(length) || Number(length) !== release.size)) {
      await res.body.cancel().catch(() => undefined)
      throw new InstallError('size')
    }
    const reader = res.body.getReader()
    const chunks: Buffer[] = []
    let received = 0
    try {
      for (;;) {
        signal.throwIfAborted()
        const { done, value } = await reader.read()
        if (done) break
        received += value.length
        if (received > release.size) throw new InstallError('size')
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
        onProgress?.(received, release.size)
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined)
      if (signal.aborted) throw signal.reason
      if (error instanceof InstallError) throw error
      throw new InstallError('download')
    }
    if (received !== release.size) throw new InstallError('size')
    return Buffer.concat(chunks)
  }

  private manifestProblem(entry: CatalogueEntry, release: CatalogueRelease, manifest: { id: string; version: string; status: string; command: string[] }, paths: Set<string>): boolean {
    const script = manifest.command[1]
    return manifest.id !== entry.id || manifest.version !== release.version || manifest.status !== entry.status || manifest.command[0] !== 'node' || script === undefined || !paths.has(script)
  }

  /** Write the archive and its files into `temp` and check the manifest. */
  private async unpack(entry: CatalogueEntry, release: CatalogueRelease, bytes: Buffer, temp: string, signal: AbortSignal): Promise<void> {
    const files = decodeBundle(bytes)
    const filesDir = path.join(temp, FILES)
    await mkdir(filesDir, { recursive: true })
    await writeFile(path.join(temp, ARCHIVE), bytes, { flag: 'wx' })
    for (const file of files) {
      signal.throwIfAborted()
      const target = inFolder(filesDir, file.path)
      const relative = path.relative(filesDir, target)
      if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) throw new InstallError('unsafe')
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, file.data, { flag: 'wx' })
    }
    let manifest
    try {
      manifest = await loadManifest(filesDir)
    } catch {
      throw new InstallError('manifest')
    }
    if (this.manifestProblem(entry, release, manifest, new Set(files.map((file) => file.path)))) throw new InstallError('manifest')
  }

  /** Move `temp` into place, keeping the old folder until the new one is there. */
  private async swap(entry: CatalogueEntry, temp: string): Promise<void> {
    const target = this.folder(entry)
    if (!(await this.hasFiles(entry.id))) {
      await replaceFile(temp, target)
      return
    }
    const old = path.join(this.deps.root, randomName('.old-'))
    await replaceFile(target, old)
    try {
      await replaceFile(temp, target)
    } catch (error) {
      await replaceFile(old, target).catch(() => undefined)
      throw error
    }
    await rm(old, { recursive: true, force: true }).catch(() => undefined)
  }
}
