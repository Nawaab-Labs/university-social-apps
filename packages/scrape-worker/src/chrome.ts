/**
 * Google Chrome is not in the public image: nothing grants the right to
 * redistribute it (scrape-worker.md SW-07). It is found where Playwright looks
 * for it, or, only when asked, downloaded from Google into a volume.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { Env } from './managed/credentials.js'

const REPOSITORY = 'https://dl.google.com/linux/chrome/deb'
/** The image links /opt/google/chrome to the same folder under this volume. */
const DEFAULT_DIR = '/chrome'
export const CHROME_PATH = '/opt/google/chrome/chrome'

export const findChrome = (file: string = CHROME_PATH): boolean => existsSync(file)

export const CHROME_MISSING = [
  'Google Chrome is not installed. The MSRIT portal only accepts a real Chrome, and this image does not include it.',
  "To download it from Google into a volume, accepting Google's Chrome terms of service (https://www.google.com/chrome/terms/),",
  'set CHROME_DOWNLOAD=accept and mount a writable volume at /chrome. amd64 only.',
].join('\n')

/** The newest stable package's path and SHA-256, from the repository's package index. */
export function parsePackageIndex(index: string): { filename: string; sha256: string } {
  for (const stanza of index.split(/\n\n+/)) {
    const field = (name: string): string | undefined => new RegExp(`^${name}: (.+)$`, 'm').exec(stanza)?.[1]?.trim()
    if (field('Package') !== 'google-chrome-stable') continue
    const filename = field('Filename')
    const sha256 = field('SHA256')
    if (filename && /^pool\/[\w./+~-]+\.deb$/.test(filename) && !filename.includes('..') && sha256 && /^[0-9a-f]{64}$/.test(sha256)) {
      return { filename, sha256 }
    }
  }
  throw new Error("Google's package index does not list google-chrome-stable.")
}

export async function installChrome({ env, fetchImpl = fetch, log }: { env: Env; fetchImpl?: typeof fetch; log: (line: string) => void }): Promise<void> {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Google publishes this download for Linux amd64 only.')
  const root = env.CHROME_DIR || DEFAULT_DIR
  const target = path.join(root, 'opt', 'google', 'chrome')
  if (existsSync(path.join(target, 'chrome'))) return
  await mkdir(root, { recursive: true })
  const work = await mkdtemp(path.join(root, '.download-'))
  try {
    const index = await fetchImpl(`${REPOSITORY}/dists/stable/main/binary-amd64/Packages`, { signal: AbortSignal.timeout(60_000) })
    if (!index.ok) throw new Error(`Google's package index could not be read (HTTP ${index.status}).`)
    const { filename, sha256 } = parsePackageIndex(await index.text())

    log('Downloading Google Chrome from Google...')
    const response = await fetchImpl(`${REPOSITORY}/${filename}`, { signal: AbortSignal.timeout(10 * 60_000) })
    if (!response.ok || !response.body) throw new Error(`The Chrome download failed (HTTP ${response.status}).`)
    const file = path.join(work, 'chrome.deb')
    const hash = createHash('sha256')
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          hash.update(chunk)
          yield chunk
        }
      },
      createWriteStream(file),
    )
    if (hash.digest('hex') !== sha256) throw new Error("The Chrome download does not match Google's checksum.")

    const unpacked = path.join(work, 'root')
    await promisify(execFile)('dpkg-deb', ['-x', file, unpacked])
    await mkdir(path.dirname(target), { recursive: true })
    await rm(target, { recursive: true, force: true })
    // Within one volume, so the folder appears whole.
    await rename(path.join(unpacked, 'opt', 'google', 'chrome'), target)
    log('Google Chrome was downloaded.')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** At start: downloads when asked to, and says whether Chrome is there. */
export async function ensureChrome(env: Env, log: (line: string) => void): Promise<boolean> {
  if (findChrome()) return true
  if (env.CHROME_DOWNLOAD === 'accept') await installChrome({ env, log })
  return findChrome()
}
