import type { Readable, Writable } from 'node:stream'
import { LineDecoder } from '../protocol/codec.js'
import {
  encodeMessage,
  parseHostMessage,
  type HostMessage,
  type ScrapeErrorEntry,
  type ScraperMessage,
  type ScrapeResultDocument,
} from '../protocol/messages.js'

/** The parts of `msrit-scraper`'s `scrape()` options this adapter passes. */
export interface ScrapeOptions {
  credentials: {
    usn: string
    dob: { dd: string; mm: string; yyyy: string }
    secondFactor: { type: string; value: string }
  }
  stages: string[]
  headless: boolean
  signal: AbortSignal
  onStage: (stage: string) => void
  onProgress: (progress: { stage: string; done: number; total: number }) => void
  /** A person answers, through the host. No automatic reader (SW-08). */
  onSecurityCode: (request: { image: string; mime: string; attempt: number; maxAttempts: number }) => Promise<string>
}

export type Scrape = (options: ScrapeOptions) => Promise<unknown>

const DATA_SETS = ['academics', 'academic_history'] as const

function credentialsFrom(values: Record<string, string>): ScrapeOptions['credentials'] | null {
  const dob = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(values.dob?.trim() ?? '')
  const { usn, second_factor_type: type, second_factor_value: value } = values
  if (!dob || !usn || !type || !value) return null
  const [, dd = '', mm = '', yyyy = ''] = dob
  return { usn: usn.trim(), dob: { dd, mm, yyyy }, secondFactor: { type: type.trim(), value: value.trim() } }
}

const codeName = (value: unknown, fallback: string): string =>
  typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : fallback

/** Only the upload data sets and the errors leave the adapter. */
function resultFrom(value: unknown): ScrapeResultDocument {
  const source = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const errors = Array.isArray(source.errors) ? (source.errors as Partial<ScrapeErrorEntry>[]) : []
  const result: ScrapeResultDocument = {
    schema_version: 1,
    errors: errors.map((entry) => ({
      stage: codeName(entry.stage, 'login'),
      code: codeName(entry.code, 'unknown'),
      message: String(entry.message ?? '').slice(0, 300),
    })),
  }
  for (const set of DATA_SETS) if (source[set] !== undefined) result[set] = source[set]
  return result
}

const failure = (code: string, message: string): ScrapeResultDocument => ({
  schema_version: 1,
  errors: [{ stage: 'login', code, message }],
})

/**
 * One run of the MSRIT library over the protocol: resolves once the result is
 * written, or once the host cancelled or went away. `scrape` is passed in so
 * that tests never reach the portal.
 */
export function runAdapter(scrape: Scrape, input: Readable, output: Writable): Promise<void> {
  const decoder = new LineDecoder()
  const abort = new AbortController()
  const codes = new Map<string, (code: string) => void>()
  let requests = 0
  let started = false

  const send = (message: ScraperMessage): void => {
    if (!abort.signal.aborted && output.writable) output.write(encodeMessage(message))
  }

  const askForCode: ScrapeOptions['onSecurityCode'] = ({ image, mime, attempt, maxAttempts }) =>
    new Promise<string>((resolve, reject) => {
      if (abort.signal.aborted) return reject(new Error('Cancelled.'))
      const id = String(++requests)
      const onAbort = (): void => {
        codes.delete(id)
        reject(new Error('Cancelled.'))
      }
      abort.signal.addEventListener('abort', onAbort, { once: true })
      codes.set(id, (code) => {
        codes.delete(id)
        abort.signal.removeEventListener('abort', onAbort)
        resolve(code)
      })
      send({ type: 'code_request', request_id: id, image, mime: mime as 'image/png', attempt, max_attempts: maxAttempts })
    })

  const run = async (start: Extract<HostMessage, { type: 'start' }>): Promise<ScrapeResultDocument> => {
    const credentials = credentialsFrom(start.credentials)
    if (!credentials) return failure('invalid_details', 'The details are not in the expected form.')
    try {
      return resultFrom(
        await scrape({
          credentials,
          stages: DATA_SETS.filter((set) => start.stages.includes(set)),
          headless: start.headless,
          signal: abort.signal,
          onStage: (stage) => send({ type: 'stage', stage }),
          onProgress: ({ stage, done, total }) => send({ type: 'progress', stage, done, total }),
          onSecurityCode: askForCode,
        }),
      )
    } catch (error) {
      // A thrown message can repeat what was typed, so only its kind is passed on.
      return error instanceof TypeError
        ? failure('invalid_details', 'The portal library refused the details.')
        : failure('unknown', 'The portal library failed.')
    }
  }

  return new Promise<void>((resolve) => {
    const cancel = (): void => {
      abort.abort()
      // Before the start there is nothing to wind down; after it, the library closes its browser first.
      if (!started) resolve()
    }
    input.on('end', cancel)
    input.on('error', cancel)
    input.on('data', (chunk: Buffer) => {
      try {
        decoder.push(chunk, (line) => {
          const message = parseHostMessage(line)
          if (message?.type === 'cancel') cancel()
          else if (message?.type === 'code') codes.get(message.request_id)?.(message.code)
          else if (message?.type === 'start' && !started) {
            started = true
            void run(message).then((result) => {
              if (abort.signal.aborted || !output.writable) return resolve()
              output.write(encodeMessage({ type: 'result', result }), () => resolve())
            })
          }
        })
      } catch {
        cancel()
      }
    })
  })
}
