import type { ScrapeNeeds } from '../../shared/ipc'

/**
 * What the app says for each library error code. The library's own messages
 * are for a developer's log and can name portal pages, so they are never shown
 * to the student and never logged: only the code is used.
 */

export class ChromeNotInstalledError extends Error {
  constructor(message = 'Google Chrome is not installed.', options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ChromeNotInstalledError'
  }
}

/** The student did not type the code in time. Carries the library's own code, so `scrape` reports it as that. */
export class SecurityCodeTimeoutError extends Error {
  readonly code = 'security_code_timeout'
  constructor() {
    super('No security code was entered in time.')
    this.name = 'SecurityCodeTimeoutError'
  }
}

/** The student pressed Cancel while the app waited for the code. */
export class ScrapeCancelledError extends Error {
  readonly code = 'cancelled'
  constructor() {
    super('The fetch was cancelled.')
    this.name = 'ScrapeCancelledError'
  }
}

export interface ErrorInfo {
  message: string
  needs: ScrapeNeeds
}

/** Plain words, one per code. Keep each short; nothing here may include a value the student typed. */
const MESSAGES: Record<string, ErrorInfo> = {
  auth_failed: {
    message: 'The portal did not accept your details. Check your USN, date of birth and second factor, then try again.',
    needs: 'details',
  },
  security_code_too_many_wrong: {
    message: 'The security code was not accepted too many times. Start again and type the new code carefully.',
    needs: null,
  },
  security_code_timeout: {
    message: 'No security code was entered in time. Start again when you are ready to type it.',
    needs: null,
  },
  security_code_abstained: {
    message: 'The security code could not be read confidently. Try again or choose manual entry in Settings.',
    needs: null,
  },
  security_code_no_provider: {
    message: 'The portal asked for a security code and the app could not show it. Try again.',
    needs: null,
  },
  portal_unreachable: {
    message: 'The portal could not be reached. Check your internet connection, or try again later: the portal may be down.',
    needs: null,
  },
  portal_network_blocked: {
    message: 'The portal does not accept this network. If you use a VPN or proxy, switch it off or try another network.',
    needs: null,
  },
  portal_identity_blocked: {
    message: 'The portal turned this browser away. Nothing is wrong with your details. Try again later.',
    needs: null,
  },
  rate_limited: {
    message: 'The portal says it is getting too many requests. Wait a while before trying again.',
    needs: null,
  },
  portal_changed: {
    message: 'The portal looks different from what the app expects, so it could not read this. The app may need an update.',
    needs: null,
  },
  chrome_not_installed: {
    message: 'Google Chrome is not installed (or could not be started). Install it from google.com/chrome, then try again.',
    needs: 'chrome',
  },
  invalid_details: {
    message: 'Your saved details are not in the form the portal needs. Remove them and enter them again.',
    needs: 'details',
  },
  cancelled: {
    message: 'Cancelled. Nothing was changed.',
    needs: null,
  },
}

const UNKNOWN: ErrorInfo = {
  message: 'Something went wrong while reading the portal. If the Chrome window was closed, start again and leave it open.',
  needs: null,
}

/** The student-facing words for a library error code (or one of ours). Unknown codes get a general message. */
export function describeErrorCode(code: string | undefined): ErrorInfo {
  return (code !== undefined && Object.hasOwn(MESSAGES, code) ? MESSAGES[code] : undefined) ?? UNKNOWN
}

/** A stable code for anything thrown: the error's own `code` if it is a plain code string, else `unknown`. */
export function codeOf(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  return typeof code === 'string' && /^[a-z][a-z0-9_]*$/.test(code) ? code : 'unknown'
}

/**
 * The code for one `result.errors` entry. The library gives every login refusal
 * the code `auth_failed`; if a refusal ever arrives without a code, its
 * "Login failed" message still means the portal did not accept the details.
 * The message is only matched, never shown.
 */
export function codeOfEntry(entry: { stage?: string; code?: string; message?: string }): string {
  const code = typeof entry.code === 'string' ? entry.code : 'unknown'
  if (code === 'unknown' && entry.stage === 'login' && /^Login failed/i.test(String(entry.message ?? ''))) return 'auth_failed'
  return code
}
