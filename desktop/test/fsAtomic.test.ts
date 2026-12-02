import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { replaceFile } from '../src/main/fsAtomic'
import { useTempDir } from './helpers'

const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code })

/** A rename that fails with `codes` in turn, then succeeds. */
function flaky(...codes: string[]) {
  const calls: Array<[string, string]> = []
  const waits: number[] = []
  return {
    calls,
    waits,
    rename: async (from: string, to: string) => {
      calls.push([from, to])
      const code = codes[calls.length - 1]
      if (code) throw errno(code)
    },
    sleep: async (ms: number) => {
      waits.push(ms)
    },
  }
}

describe('replaceFile', () => {
  const dir = useTempDir()

  it('replaces an existing file', async () => {
    const target = join(dir.path(), 'a.json')
    await writeFile(target, 'old')
    await writeFile(`${target}.tmp`, 'new')
    await replaceFile(`${target}.tmp`, target)
    expect(await readFile(target, 'utf8')).toBe('new')
  })

  it('retries on Windows while a scanner holds the file, with growing waits', async () => {
    const fake = flaky('EPERM', 'EBUSY', 'EACCES')
    await replaceFile('a.tmp', 'a', { platform: 'win32', rename: fake.rename, sleep: fake.sleep })
    expect(fake.calls).toHaveLength(4)
    expect(fake.waits).toEqual([20, 50, 100])
  })

  it('gives up on Windows after the last wait and throws the last error', async () => {
    const fake = flaky('EPERM', 'EPERM', 'EPERM', 'EPERM', 'EPERM', 'EBUSY')
    await expect(replaceFile('a.tmp', 'a', { platform: 'win32', rename: fake.rename, sleep: fake.sleep })).rejects.toMatchObject({ code: 'EBUSY' })
    expect(fake.calls).toHaveLength(6)
  })

  it('does not retry other errors on Windows', async () => {
    const fake = flaky('ENOENT')
    await expect(replaceFile('a.tmp', 'a', { platform: 'win32', rename: fake.rename, sleep: fake.sleep })).rejects.toMatchObject({ code: 'ENOENT' })
    expect(fake.calls).toHaveLength(1)
  })

  it('does not retry on macOS or Linux, where EPERM is a real refusal', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const fake = flaky('EPERM')
      await expect(replaceFile('a.tmp', 'a', { platform, rename: fake.rename, sleep: fake.sleep })).rejects.toMatchObject({ code: 'EPERM' })
      expect(fake.calls).toHaveLength(1)
    }
  })
})
