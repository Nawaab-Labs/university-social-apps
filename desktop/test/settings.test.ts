import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SettingsStore } from '../src/main/settings'
import { useTempDir } from './helpers'

describe('SettingsStore', () => {
  const tmp = useTempDir()
  const file = () => join(tmp.path(), 'nested', 'settings.json')

  it('starts with diagnostics off', async () => {
    expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: false, sendSelection: [] })
  })

  it('remembers the switch across restarts', async () => {
    await new SettingsStore(file()).setDiagnostics(true)
    expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: true, sendSelection: [] })
    const again = new SettingsStore(file())
    await again.setDiagnostics(false)
    expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: false, sendSelection: [] })
  })

  it('only a real true turns it on', async () => {
    const store = new SettingsStore(file())
    await store.setDiagnostics(true)
    for (const text of ['{"diagnostics":"true"}', '{"diagnostics":1}', 'not json', '[]', 'null']) {
      await writeFile(file(), text)
      expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: false, sendSelection: [] })
    }
  })

  it('stores nothing but the two choices', async () => {
    const store = new SettingsStore(file())
    await store.setDiagnostics(true)
    expect(JSON.parse(await readFile(file(), 'utf8'))).toEqual({ diagnostics: true, sendSelection: [] })
  })

  it('remembers which data sets were ticked at the last send, and keeps only sendable ones', async () => {
    const store = new SettingsStore(file())
    await store.setSendSelection(['academic_history', 'fee_profile', 'academics', 'academics', 'photo', 7])
    expect((await new SettingsStore(file()).get()).sendSelection).toEqual(['academics', 'academic_history'])
    await store.setSendSelection(['academics'])
    expect((await new SettingsStore(file()).get()).sendSelection).toEqual(['academics'])
    await store.setSendSelection('academics')
    expect((await new SettingsStore(file()).get()).sendSelection).toEqual([])
  })

  it('never lets a hand-edited file add a data set that may not be sent', async () => {
    await new SettingsStore(file()).setDiagnostics(false)
    await writeFile(file(), JSON.stringify({ diagnostics: false, sendSelection: ['fee_profile', 'academics', { toString: 1 }] }))
    expect((await new SettingsStore(file()).get()).sendSelection).toEqual(['academics'])
  })

  it('setting one choice keeps the other', async () => {
    const store = new SettingsStore(file())
    await store.setSendSelection(['academics'])
    await store.setDiagnostics(true)
    expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: true, sendSelection: ['academics'] })
  })
})
