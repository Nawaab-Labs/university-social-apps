import { rename } from 'node:fs/promises'

/**
 * Replacing a file by renaming a finished temporary file over it. On macOS and
 * Linux that always works. On Windows the rename fails with EPERM, EBUSY or
 * EACCES for a moment whenever something else has the target open: Defender
 * scanning the file we just wrote, the search indexer, a backup tool. Those
 * clear within a few hundred milliseconds, so retry a few times before giving up.
 */

const RETRYABLE_ON_WINDOWS = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RETRY_DELAYS_MS = [20, 50, 100, 200, 400]

export interface ReplaceOptions {
  platform?: NodeJS.Platform
  rename?: (from: string, to: string) => Promise<void>
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Move `from` over `to`, retrying on Windows where a scanner may briefly hold the target. */
export async function replaceFile(from: string, to: string, options: ReplaceOptions = {}): Promise<void> {
  const platform = options.platform ?? process.platform
  const move = options.rename ?? rename
  const sleep = options.sleep ?? defaultSleep
  for (let attempt = 0; ; attempt += 1) {
    try {
      await move(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      const delay = RETRY_DELAYS_MS[attempt]
      if (platform !== 'win32' || delay === undefined || code === undefined || !RETRYABLE_ON_WINDOWS.has(code)) throw error
      await sleep(delay)
    }
  }
}
