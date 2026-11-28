import { chromium } from 'playwright-core'
import { ChromeNotInstalledError } from './scraper/errors'

/**
 * Launching the student's Chrome from the main process with Playwright. In
 * this shell it only opens `about:blank` as a smoke test; it never contacts the
 * portal (scraping is DESK-08).
 */

export interface PageLike {
  goto(url: string): Promise<unknown>
  url(): string
}

export interface BrowserLike {
  version(): string
  newPage(): Promise<PageLike>
  close(): Promise<void>
  on(event: 'disconnected', listener: () => void): unknown
}

export type BrowserLauncher = () => Promise<BrowserLike>

/** Starts a visible instance of the installed Google Chrome. */
export const launchInstalledChrome: BrowserLauncher = () =>
  chromium.launch({ channel: 'chrome', headless: false })

export class ChromeAlreadyRunningError extends Error {
  constructor() {
    super('Chrome is already open from this app.')
    this.name = 'ChromeAlreadyRunningError'
  }
}

export class ChromeLaunchError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('Chrome could not be started.', options)
    this.name = 'ChromeLaunchError'
  }
}

/** Playwright words a missing channel several ways across versions and platforms. */
function looksLikeMissingChrome(error: unknown): boolean {
  const text = error instanceof Error ? error.message : ''
  return /distribution 'chrome' is not found|executable doesn't exist|is not installed/i.test(text)
}

export class ChromeSession {
  private browser: BrowserLike | null = null
  private starting = false

  constructor(
    private readonly launcher: BrowserLauncher = launchInstalledChrome,
    private readonly onChange: () => void = () => undefined,
  ) {}

  get running(): boolean {
    return this.browser !== null || this.starting
  }

  /** Open Chrome visibly at about:blank and leave it open. */
  async smokeTest(): Promise<{ chromeVersion: string; url: string }> {
    if (this.running) throw new ChromeAlreadyRunningError()
    this.starting = true
    this.onChange()
    let browser: BrowserLike
    try {
      browser = await this.launcher()
    } catch (error) {
      this.starting = false
      this.onChange()
      if (looksLikeMissingChrome(error)) {
        throw new ChromeNotInstalledError('Google Chrome is not installed.', { cause: error })
      }
      throw new ChromeLaunchError({ cause: error })
    }
    this.starting = false
    this.browser = browser
    browser.on('disconnected', () => {
      if (this.browser === browser) {
        this.browser = null
        this.onChange()
      }
    })
    try {
      const page = await browser.newPage()
      await page.goto('about:blank')
      this.onChange()
      return { chromeVersion: browser.version(), url: page.url() }
    } catch (error) {
      await this.close()
      throw new ChromeLaunchError({ cause: error })
    }
  }

  async close(): Promise<void> {
    const browser = this.browser
    this.browser = null
    if (browser) {
      await browser.close().catch(() => undefined)
      this.onChange()
    }
  }
}
