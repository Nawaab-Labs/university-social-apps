import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { replaceFile } from './fsAtomic'
import { PUSHABLE_DATASETS, isPushableDataset, type PushableDataset } from '../shared/datasets'
import { DEFAULT_OCR_ENDPOINT, normalizeOcrEndpoint, type AppSettings, type OcrSettings } from '../shared/ipc'

/** Preferences stored in plain JSON next to the encrypted files. */
const DEFAULTS: AppSettings = {
  diagnostics: false,
  sendSelection: [],
  ocr: { mode: 'automatic', provider: 'bundled', localConsent: 'pending', endpoint: DEFAULT_OCR_ENDPOINT },
}

/** Only the sendable data sets, once each, in a fixed order. */
export function cleanSelection(value: unknown): PushableDataset[] {
  const given = Array.isArray(value) ? value : []
  return PUSHABLE_DATASETS.filter((name) => given.some((item) => isPushableDataset(item) && item === name))
}

function ocrFields(value: unknown): { mode: OcrSettings['mode'] | null; endpoint: string | null } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { mode: null, endpoint: null }
  const given = value as Partial<Record<keyof OcrSettings, unknown>>
  return {
    mode: given.mode === 'automatic' || given.mode === 'manual' ? given.mode : null,
    endpoint: normalizeOcrEndpoint(given.endpoint),
  }
}

function isDefaultLocalEndpoint(endpoint: string): boolean {
  const url = new URL(endpoint)
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && url.port === '8765' && url.pathname === '/v1/ocr'
}

export class SettingsStore {
  private current = DEFAULTS
  private loaded: Promise<void> | null = null
  private writes = Promise.resolve()

  constructor(private readonly filePath: string) {}

  async get(): Promise<AppSettings> {
    await (this.loaded ??= this.load())
    await this.writes
    return { ...this.current, ocr: { ...this.current.ocr }, sendSelection: [...this.current.sendSelection] }
  }

  setDiagnostics(on: boolean): Promise<void> {
    return this.update({ diagnostics: on === true })
  }

  setSendSelection(selection: unknown): Promise<void> {
    return this.update({ sendSelection: cleanSelection(selection) })
  }

  async setOcrSettings(value: unknown): Promise<boolean> {
    const { mode, endpoint } = ocrFields(value)
    if (!mode || !endpoint) return false
    const provider = (value as Partial<OcrSettings>).provider
    if (provider !== 'bundled' && provider !== 'external') return false
    await this.update((current) => ({ ocr: { ...current.ocr, mode, provider, endpoint } }))
    return true
  }

  async setLocalOcrConsent(allowed: boolean): Promise<void> {
    await this.update((current) => ({ ocr: { ...current.ocr, localConsent: allowed ? 'allowed' : 'denied' } }))
  }

  private update(change: Partial<AppSettings> | ((current: AppSettings) => Partial<AppSettings>)): Promise<void> {
    const write = this.writes.then(async () => {
      await (this.loaded ??= this.load())
      const next = { ...this.current, ...(typeof change === 'function' ? change(this.current) : change) }
      await mkdir(dirname(this.filePath), { recursive: true })
      const temp = `${this.filePath}.tmp`
      await writeFile(temp, JSON.stringify(next), { mode: 0o600 })
      await replaceFile(temp, this.filePath)
      this.current = next
    })
    // Each caller sees its own write failure. A later change can still retry.
    this.writes = write.catch(() => undefined)
    return write
  }

  private async load(): Promise<void> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.filePath, 'utf8'))
      if (typeof parsed === 'object' && parsed !== null) {
        // Anything but a real `true` leaves diagnostics off.
        const given = parsed as Partial<AppSettings>
        const { mode, endpoint } = ocrFields(given.ocr)
        this.current = {
          diagnostics: given.diagnostics === true,
          sendSelection: cleanSelection(given.sendSelection),
          ocr: mode ? {
            mode,
            endpoint: endpoint ?? DEFAULTS.ocr.endpoint,
            provider: given.ocr?.provider === 'external' || given.ocr?.provider === 'bundled'
              ? given.ocr.provider
              : endpoint && !isDefaultLocalEndpoint(endpoint) ? 'external' : 'bundled',
            localConsent: given.ocr?.localConsent === 'allowed' || given.ocr?.localConsent === 'denied' ? given.ocr.localConsent : 'pending',
          } : { ...DEFAULTS.ocr },
        }
      }
    } catch {
      // Missing or unreadable: the defaults, which are the safe ones.
    }
  }
}
