/**
 * Words that name a part of the operating system, per platform, so the window
 * says "tray" where it means Windows' notification area and never tells a
 * Windows student to unlock GNOME Keyring. `platform` is Node's `process.platform`.
 */

/** Where the app lives while its window is closed. */
export function whereItLives(platform: string): string {
  switch (platform) {
    case 'darwin':
      return 'menu bar'
    case 'win32':
      return 'notification area at the right end of the taskbar (click the ^ arrow if you do not see its icon)'
    default:
      return 'system tray'
  }
}

/** The line under the title on the home screen. */
export function livesInSentence(appVersion: string, platform: string): string {
  return `Desktop app ${appVersion}. It lives in your ${whereItLives(platform)}; closing this window keeps it running.`
}

/** What to tell a student whose computer cannot protect the saved details. */
export function noKeychainHelp(platform: string): string {
  const base = 'This computer has no keychain the app can use, so it will not keep your details.'
  switch (platform) {
    case 'linux':
      return `${base} On Linux, install and unlock GNOME Keyring or KWallet.`
    case 'win32':
      return `${base} Windows normally provides this for every signed-in account; sign in to a regular Windows account (not a temporary or guest profile) and try again.`
    default:
      return base
  }
}

/** Only macOS asks the student to allow access to the "Safe Storage" key. */
export function asksForKeychainAccess(platform: string): boolean {
  return platform === 'darwin'
}

/** The platform as the page can tell before the main process answers. */
export function platformFromUserAgent(userAgent: string): string {
  if (/Windows/i.test(userAgent)) return 'win32'
  if (/Macintosh|Mac OS X/i.test(userAgent)) return 'darwin'
  return 'linux'
}
