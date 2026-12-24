import type { Log } from './managed/types.js'

/** Error text safe to log: the first line only (browser errors append a call log that can repeat what was typed). */
export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return (message.split('\n')[0] ?? '').slice(0, 200)
}

/**
 * A logger that removes the given values from every line. Callers log counts,
 * stages and statuses only; this is the backstop for text from a library.
 */
export function createLog(prefix: string, secrets: (string | undefined)[] = [], write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Log {
  const hidden = secrets.filter((value): value is string => typeof value === 'string' && value.trim().length >= 4).map((value) => value.trim().toLowerCase())
  const redact = (text: string): string => {
    let out = text
    for (const value of hidden) {
      for (let at = out.toLowerCase().indexOf(value); at !== -1; at = out.toLowerCase().indexOf(value)) {
        out = `${out.slice(0, at)}[redacted]${out.slice(at + value.length)}`
      }
    }
    return out
  }
  return (level, message, details) => {
    const extra = details === undefined ? '' : ` ${typeof details === 'string' ? details : JSON.stringify(details)}`
    write(redact(`[${new Date().toISOString()}] [${level}] [${prefix}] ${message}${extra}`.replaceAll('\n', ' ')))
  }
}
