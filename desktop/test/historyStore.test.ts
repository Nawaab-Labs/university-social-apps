import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAX_HISTORY_ENTRIES, SendHistoryStore } from '../src/main/desktop/historyStore'
import type { SendHistoryEntry } from '../src/shared/ipc'
import { aesCipher, useTempDir } from './helpers'

const entry = (n: number, extra: Partial<SendHistoryEntry> = {}): SendHistoryEntry => ({
  at: new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString(),
  datasets: ['academics', 'academic_history'],
  result: 'sent',
  coursesStored: 5,
  historyStored: true,
  rejected: 1,
  droppedFields: 0,
  leftOut: 0,
  ...extra,
})

describe('SendHistoryStore', () => {
  const tmp = useTempDir()
  const file = () => join(tmp.path(), 'send-history.bin')

  it('keeps each send, newest first, with counts only', async () => {
    const store = new SendHistoryStore(aesCipher(), file())
    await store.add(entry(1))
    await store.add(entry(2, { coursesStored: 3, datasets: ['academics'], historyStored: false }))
    const list = await store.list()
    expect(list.map((e) => e.at)).toEqual([entry(2).at, entry(1).at])
    expect(list[0]).toEqual(entry(2, { coursesStored: 3, datasets: ['academics'], historyStored: false }))
    expect(await store.summary()).toEqual({ count: 2, lastAt: entry(2).at })
  })

  it('is empty to start with', async () => {
    const store = new SendHistoryStore(aesCipher(), file())
    expect(await store.list()).toEqual([])
    expect(await store.summary()).toEqual({ count: 0, lastAt: null })
  })

  it('is encrypted on disk', async () => {
    const store = new SendHistoryStore(aesCipher(), file())
    await store.add(entry(1))
    const raw = (await readFile(file())).toString('latin1')
    expect(raw).not.toContain('academics')
    expect(raw).not.toContain('2026')
  })

  it('survives a restart', async () => {
    const cipher = aesCipher()
    await new SendHistoryStore(cipher, file()).add(entry(1))
    expect(await new SendHistoryStore(cipher, file()).list()).toHaveLength(1)
  })

  it('keeps no more than the newest hundred', async () => {
    const store = new SendHistoryStore(aesCipher(), file())
    for (let i = 0; i < MAX_HISTORY_ENTRIES + 5; i++) await store.add(entry(i % 60, { rejected: i }))
    const list = await store.list()
    expect(list).toHaveLength(MAX_HISTORY_ENTRIES)
    expect(list[0]!.rejected).toBe(MAX_HISTORY_ENTRIES + 4)
    expect(list.at(-1)!.rejected).toBe(5)
  })

  it('does not lose entries when two sends are recorded at once', async () => {
    const store = new SendHistoryStore(aesCipher(), file())
    await Promise.all([store.add(entry(1)), store.add(entry(2)), store.add(entry(3))])
    expect(await store.list()).toHaveLength(3)
  })

  it('holds a refusal with its code, and drops anything else it was handed', async () => {
    const store = new SendHistoryStore(aesCipher(), file())
    const hostile = { ...entry(1, { result: 'refused', refusal: 'schema_invalid' }), marks: '18/25', usn: '1XX00YY000', datasets: ['academics', 'fee_profile'] } as unknown as SendHistoryEntry
    await store.add(hostile)
    const [saved] = await store.list()
    expect(saved).toEqual(entry(1, { result: 'refused', refusal: 'schema_invalid', datasets: ['academics'] }))
    expect(JSON.stringify(saved)).not.toContain('1XX00YY000')
    await store.add(entry(2, { result: 'refused', refusal: 'Not a code; <script>' }))
    expect((await store.list())[0]).not.toHaveProperty('refusal')
  })

  it('holds a send whose answer could not be read', async () => {
    const store = new SendHistoryStore(aesCipher(), file())
    await store.add(entry(1, { result: 'sent_unreadable', coursesStored: 0, historyStored: false, rejected: 0 }))
    expect((await store.list())[0]).toMatchObject({ result: 'sent_unreadable' })
  })

  it('refuses an entry that is not one', async () => {
    const store = new SendHistoryStore(aesCipher(), file())
    await expect(store.add({ at: 'never' } as unknown as SendHistoryEntry)).rejects.toThrow(TypeError)
    await expect(store.add(null as unknown as SendHistoryEntry)).rejects.toThrow(TypeError)
  })

  it('reads a file from another keychain, or a damaged one, as empty, and starts again on the next send', async () => {
    await new SendHistoryStore(aesCipher(), file()).add(entry(1))
    const other = new SendHistoryStore(aesCipher(), file())
    expect(await other.list()).toEqual([])
    await other.add(entry(2))
    expect(await other.list()).toHaveLength(1)
    await writeFile(file(), Buffer.from('garbage that is not ours'))
    expect(await other.list()).toEqual([])
  })

  it('ignores damaged entries inside a good file', async () => {
    const cipher = aesCipher()
    await writeFile(file(), await cipher.encrypt(JSON.stringify({ v: 1, entries: [entry(1), { at: 'x' }, 7, null, entry(2)] })))
    expect(await new SendHistoryStore(cipher, file()).list()).toHaveLength(2)
    await writeFile(file(), await cipher.encrypt(JSON.stringify({ v: 2, entries: [entry(1)] })))
    expect(await new SendHistoryStore(cipher, file()).list()).toEqual([])
  })

  it('clears', async () => {
    const store = new SendHistoryStore(aesCipher(), file())
    await store.add(entry(1))
    await store.clear()
    expect(await store.list()).toEqual([])
    await expect(stat(file())).rejects.toMatchObject({ code: 'ENOENT' })
    await store.clear()
  })

  it('cannot save without a keychain', async () => {
    await expect(new SendHistoryStore(aesCipher(undefined, false), file()).add(entry(1))).rejects.toMatchObject({ name: 'SecureStorageUnavailableError' })
  })
})
