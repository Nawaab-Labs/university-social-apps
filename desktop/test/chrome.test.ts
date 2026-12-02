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

  describe('on Windows', () => {
    const env = {
      LOCALAPPDATA: 'C:\\Users\\s\\AppData\\Local',
      PROGRAMFILES: 'C:\\Program Files',
      'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
      HOMEDRIVE: 'C:',
    }
    const candidatesFor = async (variables: NodeJS.ProcessEnv): Promise<string[]> => {
      const seen: string[] = []
      await findChrome({
        platform: 'win32',
        env: variables,
        isExecutable: async (candidate) => {
          seen.push(candidate)
          return false
        },
      })
      return seen
    }

    it('looks where Playwright looks, in its order, with backslashes whatever machine this runs on', async () => {
      expect(await candidatesFor(env)).toEqual([
        'C:\\Users\\s\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      ])
    })

    it('falls back to the system drive when the Program Files variables are missing', async () => {
      expect(await candidatesFor({ HOMEDRIVE: 'D:' })).toEqual([
        'D:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'D:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      ])
    })

    it('has nothing to look at without any of the variables, and so finds nothing', async () => {
      expect(await candidatesFor({})).toEqual([])
    })

    it('finds a per-user Chrome', async () => {
      const path = 'C:\\Users\\s\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'
      expect(await findChrome({ platform: 'win32', env, isExecutable: only(path) })).toBe(path)
    })

    it('finds a machine-wide Chrome in the 32-bit folder', async () => {
      const path = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
      expect(await findChrome({ platform: 'win32', env, isExecutable: only(path) })).toBe(path)
    })

    it('does not accept Microsoft Edge or Chromium, which the library refuses to drive', async () => {
      const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
      expect(await findChrome({ platform: 'win32', env, isExecutable: only(edge) })).toBeNull()
    })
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
