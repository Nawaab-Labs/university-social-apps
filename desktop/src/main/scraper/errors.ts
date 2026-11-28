/**
 * Stable error classes of the scraper library (PUBLIC-02 inventory, section 4).
 * They carry a machine `code` and no student-facing copy; the app words the
 * messages. The real `msrit-scraper` package replaces this file's twin there.
 */

export abstract class ScraperError extends Error {
  abstract readonly code: string

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = new.target.name
  }
}

export class PortalAuthError extends ScraperError {
  readonly code = 'portal_auth'
}

export class PortalCompatibilityError extends ScraperError {
  readonly code = 'portal_compatibility'
}

export class PortalUnreachableError extends ScraperError {
  readonly code = 'portal_unreachable'
}

export class PortalIdentityBlockedError extends PortalUnreachableError {
  readonly reason = 'identity_blocked'
}

export class PortalNetworkBlockedError extends PortalUnreachableError {
  readonly reason = 'network_blocked'
}

export type SecurityCodeFailure = 'timeout' | 'too_many_wrong' | 'no_provider'

export class PortalSecurityCodeError extends ScraperError {
  readonly code = 'security_code'
  readonly reason: SecurityCodeFailure

  constructor(reason: SecurityCodeFailure, message?: string) {
    super(message ?? `security code: ${reason}`)
    this.reason = reason
  }
}

export class ChromeNotInstalledError extends ScraperError {
  readonly code = 'chrome_not_installed'
}

export class RateLimitedError extends ScraperError {
  readonly code = 'rate_limited'
}
