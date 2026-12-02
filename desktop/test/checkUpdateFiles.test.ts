import { spawnSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDir } from './helpers'

const SCRIPT = join(__dirname, '../scripts/check-update-files.mjs')

const yml = (url: string, path = url) => `version: 0.1.0-test.9\nfiles:\n  - url: ${url}\n    sha512: abc==\n    size: 1\npath: ${path}\nsha512: abc==\nreleaseDate: '2026-12-02T11:43:16.909Z'\n`

describe('check-update-files', () => {
  const tmp = useTempDir()
  async function run(...texts: string[]) {
    const files: string[] = []
    for (const [index, text] of texts.entries()) {
      const file = join(tmp.path(), `latest-${index}.yml`)
      await writeFile(file, text)
      files.push(file)
    }
    return spawnSync(process.execPath, [SCRIPT, ...files], { encoding: 'utf8' })
  }

  it('accepts what electron-builder writes', async () => {
    expect((await run(yml('Better-University-0.1.0-test.9-mac-arm64.zip'), yml('Better-University-0.1.0-test.9-linux-x86_64.AppImage'))).status).toBe(0)
    expect((await run(yml("'Better-University-0.1.0-test.9-mac-x64.zip'"))).status).toBe(0)
  })

  it.each([
    'https://evil.example/a.zip',
    '//evil.example/a.zip',
    '/etc/passwd',
    '../a.zip',
    'sub/a.zip',
    'a..zip',
    'file:///tmp/a.zip',
    'C:\\a.zip',
    '',
  ])('refuses %j in a url', async (bad) => {
    const result = await run(yml(bad, 'ok.zip'))
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('not a bare file name')
  })

  it('refuses a bad path entry, a file with no entries, a missing file and no files', async () => {
    expect((await run(yml('ok.zip', 'https://evil.example/a.zip'))).status).toBe(1)
    expect((await run('version: 1\n')).status).toBe(1)
    expect(spawnSync(process.execPath, [SCRIPT, join(tmp.path(), 'nothing.yml')], { encoding: 'utf8' }).status).toBe(1)
    expect(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status).toBe(1)
  })

  it('fails when any one of several files is bad', async () => {
    expect((await run(yml('ok.zip'), yml('https://evil.example/a.zip'))).status).toBe(1)
  })
})
