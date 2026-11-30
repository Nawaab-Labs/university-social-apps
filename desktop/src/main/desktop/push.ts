import type { AcademicHistory, Academics, DatasetMap, PushableDataset } from '../../shared/datasets'
import type { ActionResult, SendHistoryEntry, SendOutcome, SendRejection } from '../../shared/ipc'
import { bodyBytes, buildParts, leftOutTotal, MAX_PUSH_BYTES, MAX_SCRAPED_AT_AGE_MS, type LeftOut, type PushParts } from '../../shared/pushBody'
import { cleanSelection } from '../settings'
import { SecureStorageDecryptError } from '../secureStorage'
import { errorCodeOf, NetworkError, postAcademics, type ClientPlatform, type FetchLike } from './api'
import type { AccountController } from './account'
import type { SendHistoryStore } from './historyStore'
import { describePushFailure, describeRejection, NETWORK_FAILURE, type Failure } from './messages'

/**
 * Sending the student's own records (DS-05, DESK-09).
 *
 * Only a click while the window is showing starts a send (DS-08), only the two
 * data sets DS-03 allows can be chosen, and only the ones ticked are mapped
 * into the body. Nothing here logs a token or a value.
 */

export interface PushBody extends PushParts {
  schema_version: 1
  scraped_at: string
  client: { app_version: string; platform: ClientPlatform; library_version: string }
}

interface Stored<T> {
  savedAt: Date
  value: T
}

export type BuildResult = { ok: true; body: PushBody; leftOut: LeftOut } | ({ ok: false } & Failure)

const DATASET_WORDS: Record<PushableDataset, string> = {
  academics: 'attendance and CIE marks',
  academic_history: 'exam history',
}

export interface BuildInput {
  selection: readonly PushableDataset[]
  data: { academics?: Stored<Academics> | null; academic_history?: Stored<AcademicHistory> | null }
  appVersion: string
  platform: ClientPlatform
  libraryVersion: string
  now: Date
}

/**
 * The body for the chosen data sets, or why there is none. `scraped_at` is the
 * oldest time among the chosen sets, so the server never thinks the data is
 * fresher than it is.
 */
export function buildPushBody(input: BuildInput): BuildResult {
  const chosen = cleanSelection(input.selection)
  if (chosen.length === 0) return { ok: false, error: 'nothing_selected', message: 'Tick at least one thing to send.' }

  const missing = chosen.filter((name) => !input.data[name])
  if (missing.length > 0) {
    const words = missing.map((name) => DATASET_WORDS[name]).join(' and ')
    return { ok: false, error: 'nothing_to_send', message: `There are no ${words} on this computer. Fetch your records first.` }
  }

  const times = chosen.map((name) => input.data[name]!.savedAt.getTime())
  const oldest = Math.min(...times)
  const tooOld = chosen.find((name) => input.now.getTime() - input.data[name]!.savedAt.getTime() > MAX_SCRAPED_AT_AGE_MS - 5 * 60 * 1000)
  if (tooOld) {
    return { ok: false, error: 'data_too_old', message: `Your ${DATASET_WORDS[tooOld]} were fetched more than seven days ago, and the server does not take records that old. Fetch them again, then send.` }
  }

  const { parts, leftOut } = buildParts(chosen, { academics: input.data.academics?.value, academic_history: input.data.academic_history?.value })
  const body: PushBody = {
    schema_version: 1,
    // A clock set back after a fetch must not make the records look newer than now.
    scraped_at: new Date(Math.min(oldest, input.now.getTime())).toISOString(),
    client: { app_version: input.appVersion, platform: input.platform, library_version: input.libraryVersion },
    ...parts,
  }
  if (bodyBytes(body) > MAX_PUSH_BYTES) {
    return { ok: false, error: 'too_large', message: 'Your records are too large to send in one go. Nothing was sent.' }
  }
  return { ok: true, body, leftOut }
}

// ---- the server's answer ----------------------------------------------------

const shortCode = (value: unknown): value is string => typeof value === 'string' && /^[a-z_]{1,40}$/.test(value)
const safeText = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value.replace(/[^A-Za-z0-9_.[\]-]/g, '?') : null

/** Reads a 200 answer into what the window shows. Null when it is not the answer we expect. */
export function parseSendAnswer(body: unknown, datasets: PushableDataset[], leftOut: LeftOut): SendOutcome | null {
  if (typeof body !== 'object' || body === null) return null
  const answer = body as { received_at?: unknown; stored?: unknown; rejected?: unknown; dropped_fields?: unknown }
  const stored = answer.stored
  if (typeof stored !== 'object' || stored === null || !Array.isArray(answer.rejected)) return null
  const { course_records: courseRecords, academic_history: historyStored } = stored as { course_records?: unknown; academic_history?: unknown }
  if (!Array.isArray(courseRecords) || typeof historyStored !== 'boolean') return null

  const storedCourses = courseRecords.slice(0, 200).flatMap((row) => {
    const code = typeof row === 'object' && row !== null ? safeText((row as { course_code?: unknown }).course_code, 40) : null
    return code ? [code] : []
  })
  const rejected: SendRejection[] = answer.rejected.slice(0, 200).flatMap((row): SendRejection[] => {
    if (typeof row !== 'object' || row === null) return []
    const item = row as { kind?: unknown; course_code?: unknown; reason?: unknown }
    if (item.kind !== 'course' && item.kind !== 'academic_history') return []
    const reason = shortCode(item.reason) ? item.reason : 'unknown'
    return [{ kind: item.kind, courseCode: safeText(item.course_code, 40), reason, message: describeRejection(reason) }]
  })
  const droppedFields = Array.isArray(answer.dropped_fields) ? answer.dropped_fields.slice(0, 25).flatMap((name) => safeText(name, 64) ?? []) : []
  const receivedAt = typeof answer.received_at === 'string' && !Number.isNaN(new Date(answer.received_at).getTime()) ? new Date(answer.received_at).toISOString() : new Date().toISOString()
  return { receivedAt, datasets, storedCourses, historyStored, rejected, droppedFields, leftOut }
}

// ---- the controller ---------------------------------------------------------

export interface PushDeps {
  account: Pick<AccountController, 'token' | 'sessionEnded'>
  store: {
    load<K extends PushableDataset>(dataset: K): Promise<DatasetMap[K] | null>
    savedAt(dataset: PushableDataset): Promise<Date | null>
  }
  settings: { setSendSelection(selection: unknown): Promise<void> }
  history: Pick<SendHistoryStore, 'add'>
  cipher: { isAvailable(): Promise<boolean> }
  fetch: FetchLike
  appVersion: string
  platform: ClientPlatform | null
  libraryVersion: string
  /** True while the app window is showing: the student is at the computer (DS-08). */
  isWindowVisible(): boolean
  scrapeRunning(): boolean
  onChange(): void
  now?: () => Date
}

type Fail = Extract<ActionResult, { ok: false }>
const fail = (error: Fail['error'], message: string): Fail => ({ ok: false, error, message })

export class PushController {
  private busy = false

  constructor(private readonly deps: PushDeps) {}

  get sending(): boolean {
    return this.busy
  }

  async send(request: unknown): Promise<ActionResult<{ outcome: SendOutcome }>> {
    const { deps } = this
    if (!deps.isWindowVisible()) return fail('window_hidden', 'Open the Better University window to send. Nothing is sent while the app is hidden.')
    if (this.busy) return fail('send_busy', 'A send is already in progress.')
    if (deps.scrapeRunning()) return fail('scrape_running', 'A fetch is running. Wait for it to finish, then send.')
    if (!deps.platform) return fail('refused', 'This kind of computer is not supported for sending.')

    const asked = typeof request === 'object' && request !== null ? (request as { datasets?: unknown }).datasets : undefined
    const selection = cleanSelection(asked)
    if (selection.length === 0) return fail('nothing_selected', 'Tick at least one thing to send.')

    // Claimed before the first await: a second click that arrives while this one is still starting must see it.
    this.busy = true
    deps.onChange()
    try {
      if (!(await deps.cipher.isAvailable())) return fail('secure_storage_unavailable', 'This computer has no keychain, so the app has no stored records to send.')
      const token = await deps.account.token()
      if (!token) return fail('not_signed_in', 'Sign in first, then send.')

      const data: BuildInput['data'] = {}
      try {
        for (const name of selection) {
          const [value, savedAt] = await Promise.all([deps.store.load(name), deps.store.savedAt(name)])
          if (value && savedAt) (data as Record<string, Stored<unknown>>)[name] = { savedAt, value }
        }
      } catch (error) {
        if (!(error instanceof SecureStorageDecryptError)) throw error
        return fail('nothing_to_send', 'The records on this computer could not be read. Fetch them again, then send.')
      }

      const now = (deps.now ?? (() => new Date()))()
      const built = buildPushBody({ selection, data, appVersion: deps.appVersion, platform: deps.platform, libraryVersion: deps.libraryVersion, now })
      if (!built.ok) return { ok: false, error: built.error, message: built.message }

      // What was ticked is remembered once a send is really going out.
      await deps.settings.setSendSelection(selection)

      let answer
      try {
        answer = await postAcademics(deps.fetch, { token, appVersion: deps.appVersion, body: built.body })
      } catch (error) {
        if (error instanceof NetworkError) return { ok: false, ...NETWORK_FAILURE, message: `${NETWORK_FAILURE.message} Nothing was sent.` }
        throw error
      }

      if (answer.status === 200) {
        const outcome = parseSendAnswer(answer.body, selection, built.leftOut)
        if (!outcome) {
          // The server took the request and answered 200: it was sent, whatever the answer said.
          await this.record({ at: now.toISOString(), datasets: selection, result: 'sent_unreadable', coursesStored: 0, historyStored: false, rejected: 0, droppedFields: 0, leftOut: leftOutTotal(built.leftOut) })
          return fail('failed', 'Better University answered, but the app could not read the answer. Your records may have been stored: check in the mobile app.')
        }
        await this.record({
          at: now.toISOString(),
          datasets: selection,
          result: 'sent',
          coursesStored: outcome.storedCourses.length,
          historyStored: outcome.historyStored,
          rejected: outcome.rejected.length,
          droppedFields: outcome.droppedFields.length,
          leftOut: leftOutTotal(outcome.leftOut),
        })
        return { ok: true, outcome }
      }

      if (answer.status === 401) {
        // The answer to the student is "sign in again" whether or not forgetting the session here worked.
        await deps.account.sessionEnded().catch((error: unknown) => {
          console.error('forgetting the ended session failed:', error instanceof Error ? error.name : 'unknown')
        })
      }
      const failure = describePushFailure(answer)
      const refusal = errorCodeOf(answer.body)
      // The server read the send and said no: that is worth a line in the history. The rest stored nothing and touched nothing.
      if ([400, 413, 422].includes(answer.status)) {
        await this.record({
          at: now.toISOString(),
          datasets: selection,
          result: 'refused',
          coursesStored: 0,
          historyStored: false,
          rejected: 0,
          droppedFields: 0,
          leftOut: leftOutTotal(built.leftOut),
          refusal: refusal && shortCode(refusal) ? refusal : 'refused',
        })
      }
      return { ok: false, ...failure }
    } catch (error) {
      console.error('sending failed:', error instanceof Error ? error.name : 'unknown')
      return fail('failed', 'The send did not work. Nothing was sent. Try again.')
    } finally {
      this.busy = false
      deps.onChange()
    }
  }

  private async record(entry: SendHistoryEntry): Promise<void> {
    try {
      await this.deps.history.add(entry)
    } catch (error) {
      // The send itself happened; a history line that could not be written must not hide that.
      console.error('writing the send history failed:', error instanceof Error ? error.name : 'unknown')
    }
  }
}
