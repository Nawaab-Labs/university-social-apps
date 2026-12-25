import { asPortalError, PortalUnreachableError } from 'msrit-scraper/errors'
import { describe, expect, it } from 'vitest'
import { PORTAL_UNREACHABLE_MESSAGE, studentMessage } from '../src/managed/messages.js'

describe('portal outages', () => {
  it.each(['ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET', 'ERR_CONNECTION_TIMED_OUT', 'ERR_NAME_NOT_RESOLVED'])('%s reaches a student as our outage copy', (reason) => {
    const error = asPortalError(new Error(`page.goto: net::${reason} at https://portal.invalid/`))
    expect(error).toBeInstanceOf(PortalUnreachableError)
    expect(studentMessage(error)).toBe(PORTAL_UNREACHABLE_MESSAGE)
  })
})
