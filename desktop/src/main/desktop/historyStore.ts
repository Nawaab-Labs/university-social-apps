import { isPushableDataset } from '../../shared/datasets'
import type { SendHistoryEntry } from '../../shared/ipc'
import { cleanSelection } from '../settings'
import { readEncryptedFile, removeFile, SecureStorageDecryptError, writeEncryptedFile, type Cipher } from '../secureStorage'

/**
 * The student's record of what they sent (DESK-09): when, which data sets,
 * how many things were stored and rejected. Counts only, never a mark, a
 * course or a name. Kept encrypted like the other local data, newest last in
 * the file and newest first when read, and capped so it cannot grow for ever.
 */

const FORMAT_VERSION = 1
export const MAX_HISTORY_ENTRIES = 100

interface HistoryFile {
  v: number
  entries: SendHistoryEntry[]
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0)

/** Keeps only what an entry is allowed to hold, so a damaged or edited file cannot carry anything else to the window. */
function cleanEntry(value: unknown): SendHistoryEntry | null {
  if (typeof value !== 'object' || value === null) return null
  const entry = value as Partial<SendHistoryEntry>
  if (typeof entry.at !== 'string' || Number.isNaN(new Date(entry.at).getTime())) return null
  if (entry.result !== 'sent' && entry.result !== 'sent_unreadable' && entry.result !== 'refused') return null
  const datasets = cleanSelection(entry.datasets).filter(isPushableDataset)
  const clean: SendHistoryEntry = {
    at: new Date(entry.at).toISOString(),
    datasets,
    result: entry.result,
    coursesStored: count(entry.coursesStored),
    historyStored: entry.historyStored === true,
    rejected: count(entry.rejected),
    droppedFields: count(entry.droppedFields),
    leftOut: count(entry.leftOut),
  }
  if (entry.result === 'refused' && typeof entry.refusal === 'string' && /^[a-z_]{1,40}$/.test(entry.refusal)) clean.refusal = entry.refusal
  return clean
}

export class SendHistoryStore {
  /** Serialises writes so two sends cannot overwrite each other. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly cipher: Cipher,
    private readonly filePath: string,
  ) {}

  add(entry: SendHistoryEntry): Promise<void> {
    const clean = cleanEntry(entry)
    if (!clean) return Promise.reject(new TypeError('not a send history entry'))
    return this.enqueue(async () => {
      const entries = await this.readEntries()
      entries.push(clean)
      const kept = entries.slice(-MAX_HISTORY_ENTRIES)
      await writeEncryptedFile(this.cipher, this.filePath, JSON.stringify({ v: FORMAT_VERSION, entries: kept } satisfies HistoryFile))
    })
  }

  /** Newest first. Empty when nothing was sent or the file cannot be read. */
  async list(): Promise<SendHistoryEntry[]> {
    await this.queue.catch(() => undefined)
    return (await this.readEntries()).reverse()
  }

  async summary(): Promise<{ count: number; lastAt: string | null }> {
    const entries = await this.list()
    return { count: entries.length, lastAt: entries[0]?.at ?? null }
  }

  clear(): Promise<void> {
    return this.enqueue(() => removeFile(this.filePath, this.cipher))
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => undefined)
    return run
  }

  private async readEntries(): Promise<SendHistoryEntry[]> {
    let text: string | null
    try {
      text = await readEncryptedFile(this.cipher, this.filePath)
    } catch (error) {
      // Written under another keychain or damaged: it cannot be read, so it starts again.
      if (error instanceof SecureStorageDecryptError) return []
      throw error
    }
    if (text === null) return []
    try {
      const parsed = JSON.parse(text) as Partial<HistoryFile> | null
      if (!parsed || parsed.v !== FORMAT_VERSION || !Array.isArray(parsed.entries)) return []
      return parsed.entries.map(cleanEntry).filter((entry): entry is SendHistoryEntry => entry !== null)
    } catch {
      return []
    }
  }
}
