import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { decodeBundle, encodeBundle, isSafeBundlePath, packScraper } from '../src/bundle.js'

const SAMPLE = fileURLToPath(new URL('../examples/sample-node', import.meta.url))

describe('release files', () => {
  let dir = ''
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'bu-bundle-'))
    await cp(SAMPLE, dir, { recursive: true })
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const put = async (file: string, text = 'x') => {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true })
    await writeFile(path.join(dir, file), text)
  }
  const names = async () => (await packScraper(dir)).map((file) => file.path).sort()

  it('packs the same folder to the same bytes, and reads them back', async () => {
    const first = encodeBundle(await packScraper(dir))
    const second = encodeBundle((await packScraper(dir)).reverse())
    expect(second.equals(first)).toBe(true)
    expect(decodeBundle(first).map((file) => file.path)).toEqual(['package.json', 'scraper.json', 'scraper.mjs'])
  })

  it('takes the named files and the production dependencies, and nothing else', async () => {
    await put('.env', 'SECRET')
    await put('captures/page.html')
    await put('package.json', JSON.stringify({ type: 'module', files: ['scraper.mjs', 'src/'], dependencies: { used: '1.0.0' }, devDependencies: { tool: '1.0.0' } }))
    await put('src/a.mjs')
    await put('src/.hidden')
    await put('node_modules/used/index.js')
    await put('node_modules/tool/index.js')
    await put('node_modules/.bin/tool')
    await put('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/used': {}, 'node_modules/tool': { dev: true } } }))
    expect(await names()).toEqual(['node_modules/used/index.js', 'package.json', 'scraper.json', 'scraper.mjs', 'src/a.mjs'])
  })

  it('refuses a dependency that is not installed, a link, a glob and a command that is not node', async () => {
    await put('package.json', JSON.stringify({ files: ['scraper.mjs'], dependencies: { gone: '1.0.0' } }))
    await put('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/gone': {} } }))
    await expect(packScraper(dir)).rejects.toThrow(/npm ci/)
    await put('package.json', JSON.stringify({ files: ['*.mjs'] }))
    await expect(packScraper(dir)).rejects.toThrow(/glob/)
    await symlink(tmpdir(), path.join(dir, 'link'), 'junction')
    await put('package.json', JSON.stringify({ files: ['scraper.mjs', 'link'] }))
    await expect(packScraper(dir)).rejects.toThrow(/symbolic link/)
    await cp(fileURLToPath(new URL('../examples/sample-python/scraper.json', import.meta.url)), path.join(dir, 'scraper.json'))
    await expect(packScraper(dir)).rejects.toThrow(/node/)
  })

  it.each(['../x', '/x', 'a/../../x', 'a\\..\\x', 'C:/x', 'a//b', './x', 'con', 'a/NUL.txt', 'x.', 'x ', 'a\u0000b', ''])('treats %j as unsafe', (file) => {
    expect(isSafeBundlePath(file)).toBe(false)
  })

  it('refuses a file that is also a folder, and anything that is not the format', () => {
    expect(() => encodeBundle([{ path: 'a', data: Buffer.alloc(0) }, { path: 'a/b', data: Buffer.alloc(0) }])).toThrow(/folder/)
    for (const body of ['nonsense', '{}', '{"format":"university-social-scraper","version":2,"files":[]}', '{"format":"university-social-scraper","version":1,"files":[["a","!!"]]}']) {
      expect(() => decodeBundle(gzipSync(body))).toThrow()
    }
    expect(() => decodeBundle(Buffer.from('not gzip'))).toThrow()
  })
})
