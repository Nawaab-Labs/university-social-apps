import { access, constants } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Finding the student's own Google Chrome. The portal refuses bundled Chromium
 * at login, so the app drives the installed, branded Chrome (DS-08). Each
 * platform has a locator; Windows is here so the path is ready, and gets
 * tested for real when it ships (DESK-10).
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
    join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  ],
  linux: () => [
    '/opt/google/chrome/chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/local/bin/google-chrome',
  ],
  win32: ({ env }) =>
    [env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']]
      .filter((base): base is string => Boolean(base))
      .map((base) => join(base, 'Google', 'Chrome', 'Application', 'chrome.exe')),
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
