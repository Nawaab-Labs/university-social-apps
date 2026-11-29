import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SettingsStore } from '../src/main/settings'
import { useTempDir } from './helpers'

describe('SettingsStore', () => {
  const tmp = useTempDir()
  const file = () => join(tmp.path(), 'nested', 'settings.json')

  it('starts with diagnostics off', async () => {
    expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: false })
  })

  it('remembers the switch across restarts', async () => {
    await new SettingsStore(file()).setDiagnostics(true)
    expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: true })
    const again = new SettingsStore(file())
    await again.setDiagnostics(false)
    expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: false })
  })

  it('only a real true turns it on', async () => {
    const store = new SettingsStore(file())
    await store.setDiagnostics(true)
    for (const text of ['{"diagnostics":"true"}', '{"diagnostics":1}', 'not json', '[]', 'null']) {
      await writeFile(file(), text)
      expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: false })
    }
  })

  it('stores nothing but the switch', async () => {
    const store = new SettingsStore(file())
    await store.setDiagnostics(true)
    expect(JSON.parse(await readFile(file(), 'utf8'))).toEqual({ diagnostics: true })
  })
})
