import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ResultStore } from '../src/main/resultStore'
import { sampleAcademicHistory, sampleAcademics } from '../src/main/scraper/stub'
import { SecureStorageDecryptError, SecureStorageUnavailableError } from '../src/main/secureStorage'
import { aesCipher, useTempDir } from './helpers'

describe('ResultStore', () => {
  const tmp = useTempDir()
  const file = () => join(tmp.path(), 'nested', 'results.bin')

  it('round-trips both data sets', async () => {
    const store = new ResultStore({ cipher: aesCipher(), filePath: file() })
    await store.save('academics', sampleAcademics())
    await store.save('academic_history', sampleAcademicHistory())
    expect(await store.load('academics')).toEqual(sampleAcademics())
    expect(await store.load('academic_history')).toEqual(sampleAcademicHistory())
  })

  it('loads null before anything is saved, and when only the other data set is', async () => {
    const store = new ResultStore({ cipher: aesCipher(), filePath: file() })
    expect(await store.load('academics')).toBeNull()
    await store.save('academic_history', sampleAcademicHistory())
    expect(await store.load('academics')).toBeNull()
  })

  it('keeps the other data set when one is overwritten', async () => {
    const store = new ResultStore({ cipher: aesCipher(), filePath: file() })
    await store.save('academics', sampleAcademics())
    await store.save('academic_history', sampleAcademicHistory())
    await store.save('academics', { courses: [] })
    expect(await store.load('academics')).toEqual({ courses: [] })
    expect(await store.load('academic_history')).toEqual(sampleAcademicHistory())
  })

  it('records when a data set was saved', async () => {
    const at = new Date('2026-03-04T05:06:07.000Z')
    const store = new ResultStore({ cipher: aesCipher(), filePath: file(), now: () => at })
    expect(await store.savedAt('academics')).toBeNull()
    await store.save('academics', sampleAcademics())
    expect(await store.savedAt('academics')).toEqual(at)
  })

  it('writes nothing readable to disk', async () => {
    const store = new ResultStore({ cipher: aesCipher(), filePath: file() })
    await store.save('academics', sampleAcademics())
    const raw = await readFile(file())
    expect(raw.includes('XX101')).toBe(false)
    expect(raw.includes('course_code')).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('creates the file readable by the owner only', async () => {
    const store = new ResultStore({ cipher: aesCipher(), filePath: file() })
    await store.save('academics', sampleAcademics())
    expect((await stat(file())).mode & 0o777).toBe(0o600)
  })

  it('fails to load with the wrong key', async () => {
    await new ResultStore({ cipher: aesCipher(randomBytes(32)), filePath: file() }).save('academics', sampleAcademics())
    const other = new ResultStore({ cipher: aesCipher(randomBytes(32)), filePath: file() })
    await expect(other.load('academics')).rejects.toBeInstanceOf(SecureStorageDecryptError)
  })

  it('does not overwrite data it cannot read when saving with the wrong key', async () => {
    const original = new ResultStore({ cipher: aesCipher(randomBytes(32)), filePath: file() })
    await original.save('academics', sampleAcademics())
    const before = await readFile(file())
    const other = new ResultStore({ cipher: aesCipher(randomBytes(32)), filePath: file() })
    await expect(other.save('academic_history', sampleAcademicHistory())).rejects.toBeInstanceOf(SecureStorageDecryptError)
    expect((await readFile(file())).equals(before)).toBe(true)
  })

  it('fails to load a file that was altered', async () => {
    const key = randomBytes(32)
    const store = new ResultStore({ cipher: aesCipher(key), filePath: file() })
    await store.save('academics', sampleAcademics())
    const bytes = await readFile(file())
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff
    await writeFile(file(), bytes)
    await expect(store.load('academics')).rejects.toBeInstanceOf(SecureStorageDecryptError)
  })

  it('clear removes everything, and is fine when nothing is stored', async () => {
    const store = new ResultStore({ cipher: aesCipher(), filePath: file() })
    await store.clear()
    await store.save('academics', sampleAcademics())
    await store.clear()
    expect(await store.load('academics')).toBeNull()
    await expect(stat(file())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses to store when the keychain is unavailable', async () => {
    const store = new ResultStore({ cipher: aesCipher(randomBytes(32), false), filePath: file() })
    await expect(store.save('academics', sampleAcademics())).rejects.toBeInstanceOf(SecureStorageUnavailableError)
    await expect(stat(file())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps both writes when saves overlap', async () => {
    const store = new ResultStore({ cipher: aesCipher(), filePath: file() })
    await Promise.all([store.save('academics', sampleAcademics()), store.save('academic_history', sampleAcademicHistory())])
    expect(await store.load('academics')).toEqual(sampleAcademics())
    expect(await store.load('academic_history')).toEqual(sampleAcademicHistory())
  })

  it('rejects an unknown data set name', async () => {
    const store = new ResultStore({ cipher: aesCipher(), filePath: file() })
    // @ts-expect-error not a data set
    await expect(store.save('photo', {})).rejects.toThrow(TypeError)
    // @ts-expect-error not a data set
    await expect(store.load('photo')).rejects.toThrow(TypeError)
  })
})
