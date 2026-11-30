import type { ActionError } from '../../shared/ipc'
import { errorCodeOf, type ApiAnswer } from './api'

/**
 * What the student is told when the server (or the network) says no. Plain
 * words, no codes, nothing taken from the server's text except a short code we
 * recognise: its own messages are never shown.
 */

export interface Failure {
  error: ActionError
  message: string
}

/** "about 40 seconds", "about 3 minutes": for a `Retry-After`. */
export function waitWords(seconds: number): string {
  if (seconds < 90) return `about ${Math.max(5, Math.ceil(seconds / 5) * 5)} seconds`
  return `about ${Math.ceil(seconds / 60)} minutes`
}

export const NETWORK_FAILURE: Failure = {
  error: 'network',
  message: 'Could not reach Better University. Check your internet connection and try again.',
}

/** The answer of `POST /api/v1/desktop/session` when it was not a success. */
export function describeSessionFailure(answer: ApiAnswer): Failure {
  const code = errorCodeOf(answer.body)
  switch (answer.status) {
    case 503:
      return { error: 'switched_off', message: 'Signing in from the desktop app is switched off at the moment. Try again later.' }
    case 429:
      return { error: 'rate_limited', message: `Too many sign-in attempts from this network. Try again in ${waitWords(answer.retryAfter ?? 600)}.` }
    case 401:
      return { error: 'refused', message: 'Google sign-in could not be verified. Try again.' }
    case 403:
      if (code === 'college_account_required') {
        return {
          error: 'not_college_account',
          message: 'Sign in with your college Google account (the one that ends in @msrit.edu). Personal Google accounts do not work.',
        }
      }
      return { error: 'refused', message: 'Your Better University account cannot use the desktop app. It may be suspended or temporary.' }
    case 409:
      return {
        error: 'sign_up_first',
        message: 'You need a Better University account first. Sign up in the Better University mobile app, wait for it to finish loading your records, then come back.',
      }
    case 410:
      return { error: 'refused', message: 'This version of the app can no longer connect. Download the latest version.' }
    default:
      return { error: 'failed', message: 'Better University could not sign you in. Try again later.' }
  }
}

/** The answer of `POST /api/v1/desktop/academics` when it was not a 200. */
export function describePushFailure(answer: ApiAnswer): Failure {
  const code = errorCodeOf(answer.body)
  switch (answer.status) {
    case 401:
      return {
        error: 'session_ended',
        message: 'Your sign-in has ended (it may have expired, or your account is no longer active). Sign in again to send. Nothing was sent.',
      }
    case 503:
      return { error: 'switched_off', message: 'Sending records is switched off at the moment. Nothing was sent. Try again later.' }
    case 429: {
      const retry = answer.retryAfter ?? retryAfterOf(answer.body) ?? 60
      return {
        error: 'rate_limited',
        message: `You sent records a moment ago. The server takes one send a minute, and six an hour. Nothing was sent. Try again in ${waitWords(retry)}.`,
      }
    }
    case 413:
      return { error: 'too_large', message: 'Your records are too large to send in one go. Nothing was sent.' }
    case 410:
      return { error: 'refused', message: 'This version of the app can no longer connect. Download the latest version. Nothing was sent.' }
    case 422:
      if (code === 'scraped_at_too_old') {
        return { error: 'data_too_old', message: 'Those records are more than seven days old. Fetch them again, then send. Nothing was sent.' }
      }
      if (code === 'scraped_at_in_future') {
        return { error: 'refused', message: 'The clock on this computer looks wrong, so the records seem to be from the future. Fix the date and time, then fetch again. Nothing was sent.' }
      }
      if (code === 'identity_fields_not_accepted') {
        return { error: 'refused', message: 'The server refused the records because they contained personal details it does not take. Nothing was sent. This is a bug in the app: please report it.' }
      }
      return { error: 'refused', message: 'The server could not read the records in the shape the app sent them. Nothing was sent. If it keeps happening, report it.' }
    case 400:
      return { error: 'refused', message: 'The server could not read what the app sent. Nothing was sent. If it keeps happening, report it.' }
    default:
      return { error: 'failed', message: 'Better University had a problem receiving the records. Nothing was sent. Try again later.' }
  }
}

function retryAfterOf(body: unknown): number | null {
  if (typeof body !== 'object' || body === null) return null
  const value = (body as { retry_after?: unknown }).retry_after
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : null
}

/** The server's reason codes for a part it did not store (DS-05), in words. */
const REJECTION_REASONS: Record<string, string> = {
  unknown_offering: 'Our own records do not have this course for you yet, so it was not added.',
  duplicate_offering: 'This course was in the send more than once; the other copy was stored.',
  record_too_large: 'This record is too large to store.',
  older_than_stored: 'A newer copy of this was already stored, so it was left alone.',
  no_readable_session: 'No exam session could be read, so the exam history was not stored.',
}

export function describeRejection(reason: string): string {
  return REJECTION_REASONS[reason] ?? 'The server did not store this.'
}
