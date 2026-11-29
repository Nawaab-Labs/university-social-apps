import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AppSettings } from '../shared/ipc'

/**
 * Preferences that hold no personal data, in a small plain JSON file next to
 * the encrypted ones. Today that is one switch: diagnostics, off by default.
 */

const DEFAULTS: AppSettings = { diagnostics: false }

export class SettingsStore {
  private current: AppSettings = { ...DEFAULTS }
  private loaded = false

  constructor(private readonly filePath: string) {}

  async get(): Promise<AppSettings> {
    await this.load()
    return { ...this.current }
  }

  async setDiagnostics(on: boolean): Promise<void> {
    await this.load()
    this.current = { ...this.current, diagnostics: on === true }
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
        this.current = { diagnostics: (parsed as Partial<AppSettings>).diagnostics === true }
      }
    } catch {
      // Missing or unreadable: the defaults, which are the safe ones.
    }
  }
}
