import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CATALOGUE, type CatalogueEntry } from '../src/main/scraper/catalogue'
import { ScraperInstaller } from '../src/main/scraper/install'
import { useTempDir } from './helpers'
import { fakeGitHub, releaseUrl, sampleEntry, sampleRelease, sha256 } from './scraperHelpers'

const ASSET = 'https://release-assets.githubusercontent.com/github-production-release-asset/1/abc'

describe('installing a college scraper', () => {
  const tmp = useTempDir()
  let github: Awaited<ReturnType<typeof fakeGitHub>>
  let good: Buffer

  beforeEach(async () => {
    github = await fakeGitHub()
    good = await sampleRelease(tmp.path())
    github.reply(releaseUrl('1.0.0'), { body: good })
  })
  afterEach(() => github.close())

  const root = () => join(tmp.path(), 'scrapers')
  const installer = (entry: CatalogueEntry = sampleEntry(good), timeoutMs?: number) =>
    new ScraperInstaller({ root: root(), catalogue: [entry], fetch: github.fetch, timeoutMs })
  const left = async () => readdir(root()).catch(() => [])

  /** A release whose size and hash the catalogue does pin, so only the unpacking can refuse it. */
  function pinned(body: Buffer, version = '1.0.0'): ScraperInstaller {
    github.reply(releaseUrl(version), { body })
    return installer(sampleEntry(body, version))
  }
  const archive = (files: [string, string][]) =>
    gzipSync(JSON.stringify({ format: 'university-social-scraper', version: 1, files: files.map(([path, text]) => [path, Buffer.from(text).toString('base64')]) }))

  it('downloads, checks, unpacks and verifies the pinned release, following GitHub to its release host', async () => {
    github.reply(releaseUrl('1.0.0'), { status: 302, headers: { location: ASSET } })
    github.reply(ASSET, { body: good })
    const subject = installer()
    const progress: number[] = []
    expect(await subject.state('sample-node')).toBe('not_installed')
    await subject.install('sample-node', { onProgress: (received) => progress.push(received) })
    expect(progress.at(-1)).toBe(good.length)
    expect(await subject.state('sample-node')).toBe('installed')
    expect(await subject.verify('sample-node')).toBe(join(root(), 'sample-node', 'files'))
    expect(await left()).toEqual(['sample-node'])
    expect(github.requested).toEqual([releaseUrl('1.0.0'), ASSET])
  })

  it.each([
    ['a redirect to another host', 'https://example.test/release.gz'],
    ['a redirect to a look-alike host', 'https://github.com.example.test/release.gz'],
    ['a redirect without HTTPS', 'http://release-assets.githubusercontent.com/x'],
    ['a redirect with another port', 'https://release-assets.githubusercontent.com:8443/x'],
  ])('refuses %s and leaves nothing behind', async (_name, location) => {
    github.reply(releaseUrl('1.0.0'), { status: 302, headers: { location } })
    await expect(installer().install('sample-node')).rejects.toMatchObject({ code: 'redirect' })
    expect(github.requested).toHaveLength(1)
    expect(await left()).toEqual([])
  })

  it('refuses a redirect loop', async () => {
    github.reply(releaseUrl('1.0.0'), { status: 302, headers: { location: releaseUrl('1.0.0') } })
    await expect(installer().install('sample-node')).rejects.toMatchObject({ code: 'redirect' })
    expect(github.requested).toHaveLength(4)
  })

  it.each([
    ['changed bytes (wrong hash)', () => Buffer.from(good).fill(0, 20, 30), 'hash'],
    ['a longer file', () => Buffer.concat([good, Buffer.alloc(10)]), 'size'],
    ['a shorter file', () => good.subarray(0, good.length - 1), 'size'],
  ])('refuses %s and leaves nothing behind', async (_name, body, code) => {
    github.reply(releaseUrl('1.0.0'), { body: body() })
    await expect(installer().install('sample-node')).rejects.toMatchObject({ code })
    expect(await left()).toEqual([])
  })

  it('stops reading a body with no length header once it passes the pinned size', async () => {
    github.reply(releaseUrl('1.0.0'), { headers: { 'transfer-encoding': 'chunked' }, body: Buffer.concat([good, Buffer.alloc(1000)]), hang: true })
    await expect(installer().install('sample-node')).rejects.toMatchObject({ code: 'size' })
    expect(await left()).toEqual([])
  })

  it('can be cancelled, and gives up after its time limit', async () => {
    github.reply(releaseUrl('1.0.0'), { body: good.subarray(0, 10), hang: true })
    const abort = new AbortController()
    const install = installer().install('sample-node', { signal: abort.signal, onProgress: () => abort.abort() })
    await expect(install).rejects.toMatchObject({ code: 'cancelled' })
    await expect(installer(sampleEntry(good), 100).install('sample-node')).rejects.toMatchObject({ code: 'timeout' })
    expect(await left()).toEqual([])
  })

  it.each([
    ['climbs out with ..', [['../escape.js', 'x']]],
    ['has an absolute path', [['/tmp/escape.js', 'x']]],
    ['has a Windows drive path', [['C:/escape.js', 'x']]],
    ['uses backslashes', [['..\\escape.js', 'x']]],
    ['has two names that differ by case', [['a.js', 'x'], ['A.js', 'y']]],
  ] as [string, [string, string][]][])('refuses an archive that %s', async (_name, files) => {
    await expect(pinned(archive(files)).install('sample-node')).rejects.toMatchObject({ code: 'unsafe' })
    expect(await left()).toEqual([])
    await expect(readFile(join(tmp.path(), 'escape.js'))).rejects.toThrow()
  })

  it('refuses a file that unpacks to far more than the limit', async () => {
    const bomb = gzipSync(Buffer.alloc(200 * 1024 * 1024))
    await expect(pinned(bomb).install('sample-node')).rejects.toMatchObject({ code: 'unsafe' })
    expect(await left()).toEqual([])
  }, 30_000)

  it('refuses a release whose manifest is not the one the catalogue names', async () => {
    const other = await sampleRelease(tmp.path(), '9.9.9')
    await expect(pinned(other).install('sample-node')).rejects.toMatchObject({ code: 'manifest' })
    await expect(pinned(archive([['readme.txt', 'no manifest']])).install('sample-node')).rejects.toMatchObject({ code: 'manifest' })
    expect(await left()).toEqual([])
  })

  it('only takes a release download from the entry’s own repository', async () => {
    for (const url of ['https://github.com/other/repo/releases/download/v1/x.gz', 'http://github.com/test-owner/sample-scraper/releases/download/v1/x.gz', 'https://github.com/test-owner/sample-scraper/archive/refs/heads/main.tar.gz', `${releaseUrl('1.0.0')}?x=1`]) {
      const entry = sampleEntry(good)
      await expect(installer({ ...entry, release: { ...entry.release!, url } }).install('sample-node')).rejects.toMatchObject({ code: 'download' })
    }
    expect(github.requested).toEqual([])
  })

  it('updates to the version a newer catalogue names, and keeps the old one when the update fails', async () => {
    await installer().install('sample-node')
    const next = await sampleRelease(tmp.path(), '1.1.0')
    const updated = installer(sampleEntry(next, '1.1.0'))
    expect(await updated.state('sample-node')).toBe('update')
    // The old files no longer match what the app names, so they do not run.
    expect(await updated.verify('sample-node')).toBeNull()

    github.reply(releaseUrl('1.1.0'), { status: 500 })
    await expect(updated.install('sample-node')).rejects.toMatchObject({ code: 'download' })
    expect(await installer().verify('sample-node')).not.toBeNull()

    github.reply(releaseUrl('1.1.0'), { body: next })
    await updated.install('sample-node')
    expect(await updated.verify('sample-node')).not.toBeNull()
    expect(await left()).toEqual(['sample-node'])
  })

  it('will not run files that changed after installing, and repairs them', async () => {
    const subject = installer()
    const files = join(root(), 'sample-node', 'files')
    for (const tamper of [
      () => writeFile(join(files, 'scraper.mjs'), 'process.exit(1)'),
      () => writeFile(join(files, 'extra.mjs'), ''),
      // A junction needs no special rights on Windows; elsewhere the type is ignored.
      () => symlink(tmp.path(), join(files, 'link'), 'junction'),
      () => mkdir(join(files, 'node_modules', 'planted'), { recursive: true }).then(() => writeFile(join(files, 'node_modules', 'planted', 'index.js'), '')),
      () => writeFile(join(root(), 'sample-node', 'release.gz'), 'other'),
    ]) {
      await subject.install('sample-node')
      expect(await subject.verify('sample-node')).not.toBeNull()
      await tamper()
      expect(await subject.verify('sample-node')).toBeNull()
    }
    await subject.install('sample-node')
    expect(sha256(await readFile(join(root(), 'sample-node', 'release.gz')))).toBe(sha256(good))
  })

  it('removes an installed scraper, and never touches a path for an id it does not know', async () => {
    const subject = installer()
    await subject.install('sample-node')
    await expect(subject.remove('../sample-node')).rejects.toMatchObject({ code: 'not_ready' })
    await subject.remove('sample-node')
    expect(await left()).toEqual([])
    expect(await subject.state('sample-node')).toBe('not_installed')
  })

  it('ships a catalogue that names no release yet, so nothing but MSRIT can be run', async () => {
    expect(CATALOGUE.map((entry) => [entry.id, entry.release])).toEqual([['ststephens', null], ['srmist', null]])
    const shipped = new ScraperInstaller({ root: root(), catalogue: CATALOGUE, fetch: github.fetch })
    expect(await shipped.state('ststephens')).toBe('not_ready')
    await expect(shipped.install('srmist')).rejects.toMatchObject({ code: 'not_ready' })
    expect(github.requested).toEqual([])
  })
})
