import { MalformedMessageError } from './messages.js'

export const MAX_LINE_BYTES = 16 * 1024 * 1024
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024

export class LimitExceededError extends Error {
  constructor(what: 'line' | 'total') {
    super(`The ${what} size limit was exceeded.`)
    this.name = 'LimitExceededError'
  }
}

export interface LineLimits {
  maxLineBytes?: number
  maxTotalBytes?: number
}

/**
 * Splits a byte stream into lines without ever holding more than one line of
 * the limit: an oversized line is refused before its newline arrives.
 */
export class LineDecoder {
  private readonly parts: Buffer[] = []
  private pending = 0
  private total = 0
  private readonly utf8 = new TextDecoder('utf-8', { fatal: true })
  private readonly maxLineBytes: number
  private readonly maxTotalBytes: number

  constructor(limits: LineLimits = {}) {
    this.maxLineBytes = limits.maxLineBytes ?? MAX_LINE_BYTES
    this.maxTotalBytes = limits.maxTotalBytes ?? MAX_TOTAL_BYTES
  }

  /** Calls `onLine` for each complete, non-blank line. Return false from it to stop reading this chunk. */
  push(chunk: Buffer, onLine: (line: string) => boolean | void): void {
    this.total += chunk.length
    if (this.total > this.maxTotalBytes) throw new LimitExceededError('total')
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(0x0a, start)
      const part = chunk.subarray(start, end === -1 ? chunk.length : end)
      this.pending += part.length
      if (this.pending > this.maxLineBytes) throw new LimitExceededError('line')
      this.parts.push(part)
      if (end === -1) return
      start = end + 1
      const line = this.take()
      if (line !== '' && onLine(line) === false) return
    }
  }

  private take(): string {
    const bytes = Buffer.concat(this.parts)
    this.parts.length = 0
    this.pending = 0
    try {
      return this.utf8.decode(bytes).trim()
    } catch {
      throw new MalformedMessageError('not UTF-8')
    }
  }
}
