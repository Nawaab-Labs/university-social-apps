import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import { loadManifest, ManifestError, type ScraperManifest } from '@university-social/scraper-host'

/**
 * The student's own scraper folder. It runs unsandboxed, so the student allows
 * exactly the files that are there: a hash of all of them is kept, and checked
 * again before every run.
 */

const MAX_ENTRIES = 30_000
const MAX_BYTES = 512 * 1024 * 1024

/** The message is safe to show: it names no file contents. */
export class FolderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FolderError'
  }
}

const inside = (folder: string, target: string): boolean => {
  const relative = path.relative(folder, target)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * Every file, recursively, including `node_modules`; only a top-level `.git` is
 * left out. Links are not followed, and may only point to something that is
 * itself inside the hashed files.
 */
export async function hashFolder(folder: string): Promise<string> {
  const root = await realpath(folder)
  const git = path.join(root, '.git')
  const total = createHash('sha256')
  let entries = 0
  let bytes = 0

  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      if (prefix === '' && name === '.git') continue
      if ((entries += 1) > MAX_ENTRIES) throw new FolderError('The folder has too many files to check.')
      const full = path.join(dir, name)
      const relative = prefix + name
      const info = await lstat(full)
      // NUL separates the parts: it cannot appear in a name or a link target.
      if (info.isDirectory()) {
        total.update(`d\0${relative}\0`)
        await walk(full, `${relative}/`)
      } else if (info.isFile()) {
        if ((bytes += info.size) > MAX_BYTES) throw new FolderError('The folder is too large to check.')
        total.update(`f\0${relative}\0${await hashFile(full)}\0`)
      } else if (info.isSymbolicLink()) {
        const target = await realpath(full).catch(() => null)
        if (target === null || !inside(root, target) || inside(git, target)) {
          throw new FolderError('The folder has a link that leads outside it.')
        }
        total.update(`l\0${relative}\0${await readlink(full)}\0`)
      } else {
        throw new FolderError('The folder holds something that is not a file or a folder.')
      }
    }
  }

  await walk(root, '')
  return total.digest('hex')
}

export async function inspectFolder(folder: string): Promise<{ path: string; hash: string; manifest: ScraperManifest }> {
  const root = await realpath(folder)
  let manifest: ScraperManifest
  try {
    manifest = await loadManifest(root)
  } catch (error) {
    if (error instanceof ManifestError) throw new FolderError(`This is not a compatible scraper. ${error.message}`)
    throw error
  }
  // What is in .git is not hashed, so nothing may be run from there.
  if (manifest.command.some((entry) => /(^|[\\/=])\.git([\\/]|$)/i.test(entry))) throw new FolderError('The scraper may not run files from .git.')
  return { path: root, hash: await hashFolder(root), manifest }
}
