import { describe, expect, it } from 'vitest'
import { findChrome } from '../src/main/chrome'

const only = (...present: string[]) => async (path: string) => present.includes(path)

describe('findChrome', () => {
  it('finds Chrome in /Applications on macOS', async () => {
    const path = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    expect(await findChrome({ platform: 'darwin', home: '/Users/s', isExecutable: only(path) })).toBe(path)
  })

  it('finds a per-user Chrome on macOS', async () => {
    const path = '/Users/s/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    expect(await findChrome({ platform: 'darwin', home: '/Users/s', isExecutable: only(path) })).toBe(path)
  })

  it('finds Chrome in either Linux location, preferring the one Playwright uses', async () => {
    const both = only('/opt/google/chrome/chrome', '/usr/bin/google-chrome')
    expect(await findChrome({ platform: 'linux', isExecutable: both })).toBe('/opt/google/chrome/chrome')
    expect(await findChrome({ platform: 'linux', isExecutable: only('/usr/bin/google-chrome-stable') })).toBe(
      '/usr/bin/google-chrome-stable',
    )
  })

  it('does not accept Chromium or other browsers', async () => {
    expect(await findChrome({ platform: 'linux', isExecutable: only('/usr/bin/chromium', '/snap/bin/chromium') })).toBeNull()
  })

  it('returns null when Chrome is missing', async () => {
    expect(await findChrome({ platform: 'darwin', home: '/Users/s', isExecutable: only() })).toBeNull()
  })

  it('knows the Windows locations, from the environment', async () => {
    const seen: string[] = []
    await findChrome({
      platform: 'win32',
      env: { PROGRAMFILES: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\s\\AppData\\Local' },
      isExecutable: async (candidate) => {
        seen.push(candidate)
        return false
      },
    })
    expect(seen).toHaveLength(2)
    expect(seen.every((path) => path.endsWith('chrome.exe'))).toBe(true)
  })

  it('returns null on a platform with no locator', async () => {
    expect(await findChrome({ platform: 'freebsd', isExecutable: async () => true })).toBeNull()
  })

  it('accepts a locator for a new platform without other changes', async () => {
    const result = await findChrome({
      platform: 'sunos',
      locators: { sunos: () => ['/x/chrome'] },
      isExecutable: only('/x/chrome'),
    })
    expect(result).toBe('/x/chrome')
  })
})
