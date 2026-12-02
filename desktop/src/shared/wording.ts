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

/** The keychain's own name for the item macOS asks about. */
const MAC_ITEM = '“Better University Safe Storage”'

/** Shown while the first answer is awaited, if macOS asks about the keychain. */
export function keychainPromptHint(): string {
  return `If your Mac asks to let Better University use ${MAC_ITEM} in your keychain, enter your Mac password and choose “Always Allow”. “Allow” only lasts until you quit, so the question comes back every time you open the app. “Deny” still lets you use the app, but it will not remember anything.`
}

/** What the home screen says while the keychain is refused: why, what still works, how to fix it. */
export function keychainRefusedNotice(platform: string): { title: string; body: string } {
  const title = 'Your details will not be kept'
  const works = 'You can still sign in and fetch your records now. Your portal details and records stay in this app’s memory only and are forgotten when you quit; nothing is written to your disk.'
  if (platform === 'darwin') {
    return {
      title,
      body: `Your Mac asked to let Better University use ${MAC_ITEM} in your keychain, and the answer was Deny. ${works} To keep them, choose Save my details, enter your Mac password and choose “Always Allow”.`,
    }
  }
  if (platform === 'win32') {
    // Windows asks nothing: its data protection is tied to the signed-in account, so a failure is not a click.
    return {
      title,
      body: `Windows would not let Better University use its secure storage for your account. ${works} To keep them, choose Save my details to try again. If it keeps failing, sign out of Windows and back in, then open the app again.`,
    }
  }
  return {
    title,
    body: `Your computer’s keychain refused to let Better University use it. ${works} To keep them, choose Save my details and allow access when your computer asks.`,
  }
}

/** After Save my details when the keychain said no again. */
export function keychainStillRefused(platform: string): string {
  if (platform === 'darwin') return 'The keychain still refused, so nothing was saved. Quit Better University, open it again, and when your Mac asks, choose “Always Allow”.'
  if (platform === 'win32') return 'Windows still would not let the app use its secure storage, so nothing was saved. Sign out of Windows and back in, then open Better University again.'
  return 'The keychain still refused, so nothing was saved. Quit Better University, open it again, and allow access when your computer asks.'
}

/** Beside the diagnostics checkbox while the keychain is refused. */
export function diagnosticsOffWhileRefused(): string {
  return 'Diagnostic snapshots are switched off while your details are not being kept, because they would be written to your disk.'
}

/** After the first save of the portal details. */
export function detailsSavedMessage(keychain: string): string {
  return keychain === 'refused' ? 'Ready for this session. Your details are forgotten when you quit.' : 'Saved to your keychain.'
}

/** The line above the portal-details form. */
export function detailsStorageSentence(keychain: string): string {
  return keychain === 'refused'
    ? 'The portal asks for these when you sign in. They are kept in memory only, until you quit the app, and used only to sign in to the college portal.'
    : 'The portal asks for these when you sign in. They are kept encrypted by your operating system and used only to sign in to the college portal.'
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
