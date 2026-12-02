import { access, constants } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

/**
 * Finding the student's own Google Chrome. The portal refuses bundled Chromium
 * at login, so the app drives the installed, branded Chrome (DS-08). Each
 * platform has a locator. The list must match where Playwright looks for
 * `channel: 'chrome'`, or the app would say "found" and the launch would still
 * fail. Microsoft Edge is deliberately not accepted: the library presents
 * itself as Google Chrome and has no fallback browser.
 */

export const CHROME_DOWNLOAD_URL = 'https://www.google.com/chrome/'

export interface LocatorContext {
  env: NodeJS.ProcessEnv
  home: string
}

/** Where a stable Google Chrome may be installed, most likely first. */
export type ChromeLocator = (context: LocatorContext) => string[]

export const chromeLocators: Partial<Record<NodeJS.Platform, ChromeLocator>> = {
  darwin: ({ home }) => [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    posix.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  ],
  linux: () => [
    '/opt/google/chrome/chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/local/bin/google-chrome',
  ],
  // Playwright's order: the per-user install first, then both Program Files, then
  // the same two under the system drive when the variables are missing.
  win32: ({ env }) =>
    [
      env['LOCALAPPDATA'],
      env['PROGRAMFILES'],
      env['PROGRAMFILES(X86)'],
      env['HOMEDRIVE'] ? `${env['HOMEDRIVE']}\\Program Files` : undefined,
      env['HOMEDRIVE'] ? `${env['HOMEDRIVE']}\\Program Files (x86)` : undefined,
    ]
      .filter((base): base is string => Boolean(base))
      .map((base) => win32.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe')),
}

export interface FindChromeOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
  locators?: Partial<Record<NodeJS.Platform, ChromeLocator>>
  isExecutable?: (path: string) => Promise<boolean>
}

async function defaultIsExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** The path of the first installed Chrome found, or null. */
export async function findChrome(options: FindChromeOptions = {}): Promise<string | null> {
  const platform = options.platform ?? process.platform
  const locator = (options.locators ?? chromeLocators)[platform]
  if (!locator) return null
  const candidates = locator({ env: options.env ?? process.env, home: options.home ?? homedir() })
  const isExecutable = options.isExecutable ?? defaultIsExecutable
  for (const candidate of candidates) {
    if (await isExecutable(candidate)) return candidate
  }
  return null
}
