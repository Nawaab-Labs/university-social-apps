/** Text shown to students and the on-call when the portal could not be used, plus stage progress copy. */
import { PortalSecurityCodeError, PortalUnreachableError } from 'msrit-scraper/errors'

/** Shown when the portal cannot be reached; raw browser text stays in worker logs. */
export const PORTAL_UNREACHABLE_MESSAGE = "The college portal can't be reached right now. We'll retry automatically, so please try again in a little while."

/** Runbook that identity-block log lines point to. */
export const PORTAL_IDENTITY_BLOCK_RUNBOOK = 'developer-portal/content/runbooks/scraper-failure.md "Portal browser-identity block"'

/**
 * Copy for each security-code failure reason. None says the credentials are
 * wrong, and none feeds back-off or the concurrency cap.
 */
export const SECURITY_CODE_MESSAGES: Record<string, string> = {
  no_provider: "The college portal now asks for a security code, and the app can't show it yet. Your details are fine.",
  timeout: "We waited for the security code but didn't get it. Refresh to try again.",
  too_many_wrong: "The security code didn't match three times. Refresh to get a new one.",
}

/** The text a job's status carries for `err`. */
export function studentMessage(err: unknown): string {
  if (err instanceof PortalSecurityCodeError && Object.hasOwn(SECURITY_CODE_MESSAGES, err.reason)) {
    const copy = SECURITY_CODE_MESSAGES[err.reason]
    if (copy !== undefined) return copy
  }
  if (err instanceof PortalUnreachableError) return PORTAL_UNREACHABLE_MESSAGE
  return (err as { message?: string } | null | undefined)?.message ?? ''
}

/** Guard for the message a failed stage reports; raw technical text is replaced. */
export const GENERIC_STATUS_MESSAGE = "This is taking longer than expected — we'll keep trying."

const TECHNICAL_PATTERNS: RegExp[] = [
  /\b(?:locator|page|frame|browser|context|request|response|elementHandle|keyboard|mouse)\.[a-zA-Z]+\s*:/i,
  /\bTimeout\s+\d+\s*ms\b/i,
  /\bnet::ERR_/i,
  /\bTarget (?:page, context or browser has been )?(?:closed|crashed)\b|\bTarget closed\b|\bpage crashed\b/i,
  /\bwaiting for (?:selector|locator|navigation|function|event|load state)\b/i,
  /^\s*at\s+\S+.*[:(]\d+/m,
  /\n\s+at\s/,
  />>|=>/,
  /(?:^|[\s("'`])#[A-Za-z_][\w-]*/,
  /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|Error):/,
  /\b(?:ECONN\w+|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH)\b/,
  /\bplaywright\b|\bchromium\b|\bpuppeteer\b|\bselector\b|\bxpath\b|\bcss=|\btext=/i,
  /\bundefined\b|\[object |\bNaN\b/,
  /^\s*[{[]/,
]

export function looksTechnical(message: string): boolean {
  return TECHNICAL_PATTERNS.some((re) => re.test(message))
}

export function userFacingFailureMessage(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text || text.length > 300 || looksTechnical(text)) return GENERIC_STATUS_MESSAGE
  return text
}

/** Stage copy carries no count: apps render scraped/total beside it. */
const STAGE_MESSAGES: Record<string, string> = {
  checking: 'Checking for updates…',
  login: 'Connecting to the portal…',
  awaiting_security_code: 'Waiting for your security code…',
  dashboard: 'Reading your courses…',
  academics: 'Updating attendance and marks…',
  email_verification: 'Verifying your email…',
  mugshot: 'Updating your profile photo…',
  fee_profile: 'Updating student details…',
  timetable: 'Updating class schedule…',
  coe_calendar: 'Updating exam calendar…',
  academic_history: 'Updating academic record…',
  saving: 'Saving updates…',
}

export function stageMessage(stage: string): string {
  return STAGE_MESSAGES[stage] || 'Updating your data…'
}
