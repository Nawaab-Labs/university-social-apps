/**
 * The line protocol between a host and a scraper (scrape-worker.md SW-03).
 * One JSON object per line. An unknown `type` is ignored; anything else that is
 * not a well-formed message is an error.
 */

export const PROTOCOL_VERSION = 1

export const MAX_IMAGE_BASE64_CHARS = 400_000
export const MAX_CODE_CHARS = 64
export const CODE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const
export type CodeImageType = (typeof CODE_IMAGE_TYPES)[number]

const MAX_ERROR_ENTRIES = 1000
const MAX_ERROR_MESSAGE_CHARS = 300

export interface ScrapeErrorEntry {
  stage: string
  code: string
  message: string
}

export interface ScrapeResultDocument {
  schema_version: 1
  errors: ScrapeErrorEntry[]
  [dataSet: string]: unknown
}

export type HostMessage =
  | { type: 'start'; protocol: 1; credentials: Record<string, string>; stages: string[]; headless: boolean }
  | { type: 'code'; request_id: string; code: string }
  | { type: 'cancel' }

export type ScraperMessage =
  | { type: 'stage'; stage: string }
  | { type: 'progress'; stage: string; done: number; total: number }
  | { type: 'code_request'; request_id: string; image: string; mime: CodeImageType; attempt: number; max_attempts: number }
  | { type: 'result'; result: ScrapeResultDocument }

/** The message never repeats any part of the line: it can hold credentials, codes or records. */
export class MalformedMessageError extends Error {
  constructor(what = 'not a protocol message') {
    super(`Malformed message: ${what}.`)
    this.name = 'MalformedMessageError'
  }
}

export function encodeMessage(message: HostMessage | ScraperMessage): string {
  return `${JSON.stringify(message)}\n`
}

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const isName = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value)
const isId = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 128
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

function parseObject(line: string): Json & { type: string } {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    throw new MalformedMessageError('not JSON')
  }
  if (!isObject(value) || typeof value.type !== 'string') throw new MalformedMessageError('not an object with a type')
  return value as Json & { type: string }
}

function parseResult(value: unknown): ScrapeResultDocument {
  if (!isObject(value) || value.schema_version !== 1) throw new MalformedMessageError('unsupported result')
  const { errors } = value
  if (!Array.isArray(errors) || errors.length > MAX_ERROR_ENTRIES) throw new MalformedMessageError('bad result errors')
  return {
    ...value,
    schema_version: 1,
    errors: errors.map((entry: unknown) => {
      if (!isObject(entry) || !isName(entry.stage) || !isName(entry.code) || typeof entry.message !== 'string') {
        throw new MalformedMessageError('bad result error entry')
      }
      return { stage: entry.stage, code: entry.code, message: entry.message.slice(0, MAX_ERROR_MESSAGE_CHARS) }
    }),
  }
}

/** A line from a scraper. Null for a `type` this version does not know. */
export function parseScraperMessage(line: string): ScraperMessage | null {
  const value = parseObject(line)
  switch (value.type) {
    case 'stage':
      if (!isName(value.stage)) break
      return { type: 'stage', stage: value.stage }
    case 'progress':
      if (!isName(value.stage) || !isCount(value.done) || !isCount(value.total)) break
      return { type: 'progress', stage: value.stage, done: value.done, total: value.total }
    case 'code_request': {
      const { request_id, image, attempt, max_attempts } = value
      const mime = CODE_IMAGE_TYPES.find((type) => type === value.mime)
      if (!isId(request_id) || !mime || !isCount(attempt) || !isCount(max_attempts)) break
      if (typeof image !== 'string' || image.length === 0 || image.length > MAX_IMAGE_BASE64_CHARS) break
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image)) break
      return { type: 'code_request', request_id, image, mime, attempt, max_attempts }
    }
    case 'result':
      return { type: 'result', result: parseResult(value.result) }
    default:
      return null
  }
  throw new MalformedMessageError(`bad ${value.type}`)
}

/** A line from a host, for scrapers written in this language. Null for a `type` this version does not know. */
export function parseHostMessage(line: string): HostMessage | null {
  const value = parseObject(line)
  switch (value.type) {
    case 'start': {
      const { protocol, credentials, stages, headless } = value
      if (protocol !== PROTOCOL_VERSION || !isObject(credentials) || !Array.isArray(stages)) break
      if (!Object.values(credentials).every((v) => typeof v === 'string') || !stages.every(isName)) break
      return { type: 'start', protocol, credentials: credentials as Record<string, string>, stages, headless: headless === true }
    }
    case 'code':
      if (!isId(value.request_id) || typeof value.code !== 'string' || value.code.length > MAX_CODE_CHARS) break
      return { type: 'code', request_id: value.request_id, code: value.code }
    case 'cancel':
      return { type: 'cancel' }
    default:
      return null
  }
  throw new MalformedMessageError(`bad ${value.type}`)
}
