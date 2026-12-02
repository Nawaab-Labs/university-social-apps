import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SettingsStore } from '../src/main/settings'
import { DEFAULT_OCR_ENDPOINT } from '../src/shared/ipc'
import { useTempDir } from './helpers'

const DEFAULT_OCR = { mode: 'automatic', endpoint: DEFAULT_OCR_ENDPOINT }
const DEFAULT_SETTINGS = { diagnostics: false, sendSelection: [], ocr: DEFAULT_OCR }

describe('SettingsStore', () => {
  const tmp = useTempDir()
  const file = () => join(tmp.path(), 'nested', 'settings.json')

  it('starts with automatic OCR and diagnostics off', async () => {
    expect(await new SettingsStore(file()).get()).toEqual(DEFAULT_SETTINGS)
  })

  it('remembers the switch across restarts', async () => {
    await new SettingsStore(file()).setDiagnostics(true)
    expect(await new SettingsStore(file()).get()).toEqual({ ...DEFAULT_SETTINGS, diagnostics: true })
    const again = new SettingsStore(file())
    await again.setDiagnostics(false)
    expect(await new SettingsStore(file()).get()).toEqual(DEFAULT_SETTINGS)
  })

  it('only a real true turns it on', async () => {
    const store = new SettingsStore(file())
    await store.setDiagnostics(true)
    for (const text of ['{"diagnostics":"true"}', '{"diagnostics":1}', 'not json', '[]', 'null']) {
      await writeFile(file(), text)
      expect(await new SettingsStore(file()).get()).toEqual(DEFAULT_SETTINGS)
    }
  })

  it('stores only the app preferences', async () => {
    const store = new SettingsStore(file())
    await store.setDiagnostics(true)
    expect(JSON.parse(await readFile(file(), 'utf8'))).toEqual({ ...DEFAULT_SETTINGS, diagnostics: true })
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

  it('migrates an older file and persists independent preference updates', async () => {
    const store = new SettingsStore(file())
    await store.setDiagnostics(true)
    await writeFile(file(), JSON.stringify({ diagnostics: true, sendSelection: ['academics'] }))
    const reopened = new SettingsStore(file())
    expect(await reopened.get()).toEqual({ diagnostics: true, sendSelection: ['academics'], ocr: DEFAULT_OCR })

    const ocr = { mode: 'manual', endpoint: 'https://ocr.example.test/v1/ocr' }
    expect(await reopened.setOcrSettings(ocr)).toBe(true)
    expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: true, sendSelection: ['academics'], ocr })
  })

  it('normalizes hand-edited OCR settings before use', async () => {
    await new SettingsStore(file()).setDiagnostics(false)
    const ocr = { mode: 'manual', endpoint: '  HTTPS://OCR.EXAMPLE.TEST:443/v1/ocr  ' }
    await writeFile(file(), JSON.stringify({ ocr }))
    expect((await new SettingsStore(file()).get()).ocr).toEqual({ mode: 'manual', endpoint: 'https://ocr.example.test/v1/ocr' })

    await writeFile(file(), JSON.stringify({ ocr: { mode: 'manual', endpoint: 'https://ocr.example.test/v1/ocr?' } }))
    expect((await new SettingsStore(file()).get()).ocr).toEqual({ mode: 'manual', endpoint: DEFAULT_OCR_ENDPOINT })

    await writeFile(file(), JSON.stringify({ ocr: { mode: true, endpoint: ocr.endpoint } }))
    expect((await new SettingsStore(file()).get()).ocr).toEqual(DEFAULT_OCR)
  })

  it('returns detached settings and saves concurrent changes together', async () => {
    const store = new SettingsStore(file())
    const snapshot = await store.get()
    snapshot.ocr.mode = 'manual'
    expect((await store.get()).ocr).toEqual(DEFAULT_OCR)

    const ocr = { mode: 'manual', endpoint: 'http://[::1]:8765/v1/ocr' }
    await Promise.all([store.setSendSelection(['academics']), store.setOcrSettings(ocr), store.setDiagnostics(true)])
    expect(await new SettingsStore(file()).get()).toEqual({ diagnostics: true, sendSelection: ['academics'], ocr })
  })
})
