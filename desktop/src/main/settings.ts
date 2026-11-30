import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { PUSHABLE_DATASETS, isPushableDataset, type PushableDataset } from '../shared/datasets'
import type { AppSettings } from '../shared/ipc'

/**
 * Preferences that hold no personal data, in a small plain JSON file next to
 * the encrypted ones: the diagnostics switch (off by default) and which data
 * sets were ticked at the last send (none until the first).
 */

const DEFAULTS: AppSettings = { diagnostics: false, sendSelection: [] }

/** Only the sendable data sets, once each, in a fixed order. */
export function cleanSelection(value: unknown): PushableDataset[] {
  const given = Array.isArray(value) ? value : []
  return PUSHABLE_DATASETS.filter((name) => given.some((item) => isPushableDataset(item) && item === name))
}

export class SettingsStore {
  private current: AppSettings = { ...DEFAULTS }
  private loaded = false

  constructor(private readonly filePath: string) {}

  async get(): Promise<AppSettings> {
    await this.load()
    return { ...this.current, sendSelection: [...this.current.sendSelection] }
  }

  async setDiagnostics(on: boolean): Promise<void> {
    await this.load()
    this.current = { ...this.current, diagnostics: on === true }
    await this.write()
  }

  async setSendSelection(selection: unknown): Promise<void> {
    await this.load()
    this.current = { ...this.current, sendSelection: cleanSelection(selection) }
    await this.write()
  }

  private async write(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const temp = `${this.filePath}.tmp`
    await writeFile(temp, JSON.stringify(this.current), { mode: 0o600 })
    await rename(temp, this.filePath)
  }

  private async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const parsed: unknown = JSON.parse(await readFile(this.filePath, 'utf8'))
      if (typeof parsed === 'object' && parsed !== null) {
        // Anything but a real `true` leaves diagnostics off.
        const given = parsed as Partial<AppSettings>
        this.current = { diagnostics: given.diagnostics === true, sendSelection: cleanSelection(given.sendSelection) }
      }
    } catch {
      // Missing or unreadable: the defaults, which are the safe ones.
    }
  }
}
