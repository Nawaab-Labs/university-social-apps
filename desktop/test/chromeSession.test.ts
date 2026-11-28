import { describe, expect, it, vi } from 'vitest'
import { ChromeAlreadyRunningError, ChromeLaunchError, ChromeSession, type BrowserLike } from '../src/main/chromeSession'
import { ChromeNotInstalledError } from '../src/main/scraper/errors'

function fakeBrowser() {
  let disconnect = () => undefined as void
  const page = { goto: vi.fn(async () => undefined), url: () => 'about:blank' }
  const browser: BrowserLike = {
    version: () => '999.0.0.0',
    newPage: vi.fn(async () => page),
    close: vi.fn(async () => disconnect()),
    on: (_event, listener) => {
      disconnect = listener
    },
  }
  return { browser, page, disconnect: () => disconnect() }
}

describe('ChromeSession', () => {
  it('opens about:blank and nothing else', async () => {
    const { browser, page } = fakeBrowser()
    const session = new ChromeSession(async () => browser)
    expect(await session.smokeTest()).toEqual({ chromeVersion: '999.0.0.0', url: 'about:blank' })
    expect(page.goto).toHaveBeenCalledExactlyOnceWith('about:blank')
    expect(session.running).toBe(true)
  })

  it('refuses a second launch while one is open or starting', async () => {
    const { browser } = fakeBrowser()
    const session = new ChromeSession(async () => browser)
    const first = session.smokeTest()
    await expect(session.smokeTest()).rejects.toBeInstanceOf(ChromeAlreadyRunningError)
    await first
    await expect(session.smokeTest()).rejects.toBeInstanceOf(ChromeAlreadyRunningError)
  })

  it('can launch again once the student closes Chrome', async () => {
    const { browser, disconnect } = fakeBrowser()
    const onChange = vi.fn()
    const session = new ChromeSession(async () => browser, onChange)
    await session.smokeTest()
    disconnect()
    expect(session.running).toBe(false)
    expect(onChange).toHaveBeenCalled()
    await session.smokeTest()
    expect(session.running).toBe(true)
  })

  it('maps a missing Chrome to ChromeNotInstalledError', async () => {
    const session = new ChromeSession(async () => {
      throw new Error("browserType.launch: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome")
    })
    await expect(session.smokeTest()).rejects.toBeInstanceOf(ChromeNotInstalledError)
    expect(session.running).toBe(false)
  })

  it('maps any other launch failure to ChromeLaunchError', async () => {
    const session = new ChromeSession(async () => {
      throw new Error('boom')
    })
    await expect(session.smokeTest()).rejects.toBeInstanceOf(ChromeLaunchError)
    expect(session.running).toBe(false)
  })

  it('closes Chrome on request', async () => {
    const { browser } = fakeBrowser()
    const session = new ChromeSession(async () => browser)
    await session.smokeTest()
    await session.close()
    expect(browser.close).toHaveBeenCalledOnce()
    expect(session.running).toBe(false)
    await session.close()
  })
})
