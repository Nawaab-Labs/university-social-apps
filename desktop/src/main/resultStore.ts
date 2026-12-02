import { isDatasetName, type DatasetMap, type DatasetName } from '../shared/datasets'
import {
  readEncryptedFile,
  removeFile,
  SecureStorageDecryptError,
  writeEncryptedFile,
  type Cipher,
} from './secureStorage'

/**
 * Where scraped results live between a scrape and a push: one file under the
 * app's user-data folder, encrypted as a whole. Plain `save`, `load` and
 * `clear`; nothing here sends anything anywhere.
 */

const FORMAT_VERSION = 1

interface StoredDataset {
  saved_at: string
  value: unknown
}

interface StoreFile {
  v: number
  datasets: Partial<Record<DatasetName, StoredDataset>>
}

export interface ResultStoreOptions {
  cipher: Cipher
  /** Absolute path of the encrypted file. */
  filePath: string
  now?: () => Date
}

export class ResultStore {
  private readonly cipher: Cipher
  private readonly filePath: string
  private readonly now: () => Date
  /** Serialises writes so two saves cannot overwrite each other. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: ResultStoreOptions) {
    this.cipher = options.cipher
    this.filePath = options.filePath
    this.now = options.now ?? (() => new Date())
  }

  save<K extends DatasetName>(dataset: K, value: DatasetMap[K]): Promise<void> {
    if (!isDatasetName(dataset)) return Promise.reject(new TypeError(`unknown data set: ${String(dataset)}`))
    // Round-trip through JSON now so a value that cannot be stored fails here, not later.
    const copy: unknown = JSON.parse(JSON.stringify(value))
    return this.enqueue(async () => {
      const file = await this.readFile()
      file.datasets[dataset] = { saved_at: this.now().toISOString(), value: copy }
      await writeEncryptedFile(this.cipher, this.filePath, JSON.stringify(file))
    })
  }

  /** The stored value, or null if that data set was never saved. */
  async load<K extends DatasetName>(dataset: K): Promise<DatasetMap[K] | null> {
    if (!isDatasetName(dataset)) throw new TypeError(`unknown data set: ${String(dataset)}`)
    await this.queue.catch(() => undefined)
    const file = await this.readFile()
    const entry = file.datasets[dataset]
    return entry ? (entry.value as DatasetMap[K]) : null
  }

  /** When the data set was last saved, or null. */
  async savedAt<K extends DatasetName>(dataset: K): Promise<Date | null> {
    await this.queue.catch(() => undefined)
    const entry = (await this.readFile()).datasets[dataset]
    return entry ? new Date(entry.saved_at) : null
  }

  /** Delete everything stored. */
  clear(): Promise<void> {
    return this.enqueue(() => removeFile(this.filePath, this.cipher))
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => undefined)
    return run
  }

  private async readFile(): Promise<StoreFile> {
    const text = await readEncryptedFile(this.cipher, this.filePath)
    if (text === null) return { v: FORMAT_VERSION, datasets: {} }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      throw new SecureStorageDecryptError({ cause: error })
    }
    if (!isStoreFile(parsed)) throw new SecureStorageDecryptError()
    return parsed
  }
}

function isStoreFile(value: unknown): value is StoreFile {
  if (typeof value !== 'object' || value === null) return false
  const file = value as Partial<StoreFile>
  return file.v === FORMAT_VERSION && typeof file.datasets === 'object' && file.datasets !== null
}
