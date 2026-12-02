import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDir } from './helpers'

const mergeScript = join(__dirname, '../scripts/merge-mac-update-files.mjs')
const version = '0.1.0-test.9'
const artifact = (arch: string) => `Better-University-${version}-mac-${arch}.zip`
const fixture = (arch: string) => Buffer.from(`fixture-${arch}`)
const checksum = (arch: string) => createHash('sha512').update(fixture(arch)).digest('base64')
const metadata = (arch: string, releaseVersion = version) =>
  `version: ${releaseVersion}\nfiles:\n  - url: ${artifact(arch)}\n    sha512: ${checksum(arch)}\n    size: ${fixture(arch).length}\npath: ${artifact(arch)}\nsha512: ${checksum(arch)}\n`

describe('native macOS updater metadata', () => {
  const tmp = useTempDir()
  async function prepare(arm64 = metadata('arm64'), x64 = metadata('x64')) {
    await Promise.all([
      writeFile(join(tmp.path(), 'latest-mac-arm64.yml'), arm64),
      writeFile(join(tmp.path(), 'latest-mac-x64.yml'), x64),
      writeFile(join(tmp.path(), artifact('arm64')), fixture('arm64')),
      writeFile(join(tmp.path(), artifact('x64')), fixture('x64')),
    ])
  }
  function merge() {
    return spawnSync(process.execPath, [mergeScript, tmp.path()], { encoding: 'utf8' })
  }
  it('retains both native architecture downloads and their integrity metadata', async () => {
    await prepare()
    expect(merge().status).toBe(0)
    const combined = await readFile(join(tmp.path(), 'latest-mac.yml'), 'utf8')
    for (const arch of ['arm64', 'x64']) {
      expect(combined).toContain(artifact(arch))
      expect(combined).toContain(checksum(arch))
    }
    await expect(readFile(join(tmp.path(), 'latest-mac-arm64.yml'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(tmp.path(), 'latest-mac-x64.yml'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it.each([
    { name: 'same-size corruption', body: Buffer.alloc(fixture('x64').length), error: 'checksum mismatch' },
    { name: 'truncation', body: fixture('x64').subarray(1), error: 'size mismatch' },
  ])('refuses $name without replacing the source manifests', async ({ body, error }) => {
    await prepare()
    await writeFile(join(tmp.path(), artifact('x64')), body)
    const result = merge()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(error)
    await expect(readFile(join(tmp.path(), 'latest-mac.yml'))).rejects.toMatchObject({ code: 'ENOENT' })
    for (const arch of ['arm64', 'x64']) {
      expect(await readFile(join(tmp.path(), `latest-mac-${arch}.yml`), 'utf8')).toBe(metadata(arch))
    }
  })
  it('refuses to publish metadata from different release versions', async () => {
    await prepare(metadata('arm64'), metadata('x64', '0.1.0-test.100'))
    expect(merge().status).toBe(1)
    await expect(readFile(join(tmp.path(), 'latest-mac.yml'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('refuses a duplicate architecture instead of losing Intel or Apple silicon downloads', async () => {
    await prepare(metadata('arm64'), metadata('arm64'))
    expect(merge().status).toBe(1)
  })
  it('refuses remote or traversing updater artifact paths', async () => {
    await prepare(metadata('arm64'), metadata('x64').replaceAll(artifact('x64'), '../outside.zip'))
    expect(merge().status).toBe(1)
  })
})
