import { describe, expect, it } from 'vitest'
import { asksForKeychainAccess, diagnosticsOffWhileRefused, detailsSavedMessage, detailsStorageSentence, keychainPromptHint, keychainRefusedNotice, keychainStillRefused, livesInSentence, noKeychainHelp, platformFromUserAgent, whereItLives } from '../src/shared/wording'

describe('wording per platform', () => {
  it('names the right place the app lives', () => {
    expect(whereItLives('darwin')).toBe('menu bar')
    expect(whereItLives('linux')).toBe('system tray')
    expect(whereItLives('win32')).toMatch(/notification area/)
    expect(whereItLives('win32')).toMatch(/\^ arrow/)
  })

  it('puts it in the home-screen sentence', () => {
    expect(livesInSentence('1.2.3', 'win32')).toMatch(/^Desktop app 1\.2\.3\. It lives in your notification area/)
    expect(livesInSentence('1.2.3', 'darwin')).toContain('menu bar; closing this window keeps it running.')
  })

  it('gives only Linux the GNOME Keyring advice', () => {
    expect(noKeychainHelp('linux')).toMatch(/GNOME Keyring/)
    expect(noKeychainHelp('win32')).not.toMatch(/GNOME|KWallet/)
    expect(noKeychainHelp('win32')).toMatch(/Windows account/)
    expect(noKeychainHelp('darwin')).not.toMatch(/GNOME|Windows/)
  })

  it('shows the macOS "Safe Storage" hint on macOS only', () => {
    expect(asksForKeychainAccess('darwin')).toBe(true)
    expect(asksForKeychainAccess('win32')).toBe(false)
    expect(asksForKeychainAccess('linux')).toBe(false)
  })

  it('reads the platform from the page\'s user agent', () => {
    expect(platformFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Electron/45.5.0')).toBe('win32')
    expect(platformFromUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Electron/45.5.0')).toBe('darwin')
    expect(platformFromUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Electron/45.5.0')).toBe('linux')
  })
})

describe('keychain wording (DESK-20)', () => {
  it('tells a Mac student to choose Always Allow, and what Allow and Deny mean', () => {
    const hint = keychainPromptHint()
    expect(hint).toContain('“Always Allow”')
    expect(hint).toMatch(/“Allow” only lasts until you quit/)
    expect(hint).toMatch(/“Deny” still lets you use the app, but it will not remember anything/)
    expect(hint).toContain('Better University Safe Storage')
  })

  it('explains a refusal: what still works, what is lost, how to fix it', () => {
    const mac = keychainRefusedNotice('darwin')
    expect(mac.title).toBe('Your details will not be kept')
    expect(mac.body).toMatch(/Deny/)
    expect(mac.body).toMatch(/still sign in and fetch/)
    expect(mac.body).toMatch(/forgotten when you quit/)
    expect(mac.body).toMatch(/nothing is written to your disk/)
    expect(mac.body).toContain('Save my details')
    expect(mac.body).toContain('“Always Allow”')
    expect(keychainRefusedNotice('linux').body).not.toMatch(/Mac|Always Allow/)
  })

  it('does not promise a prompt on Windows, which has none', () => {
    const win = keychainRefusedNotice('win32')
    expect(win.body).not.toMatch(/asks|prompt|Always Allow|Mac|Deny/)
    expect(win.body).toMatch(/Windows/)
    expect(win.body).toContain('Save my details')
    expect(keychainStillRefused('win32')).not.toMatch(/asks|Always Allow|Mac/)
    expect(keychainStillRefused('win32')).toMatch(/Sign out of Windows/)
    expect(keychainRefusedNotice('linux').body).toMatch(/allow access when your computer asks/)
  })

  it('says why diagnostics are off while refused', () => {
    expect(diagnosticsOffWhileRefused()).toMatch(/switched off/)
    expect(diagnosticsOffWhileRefused()).toMatch(/disk/)
  })

  it('says what to do when the keychain still refuses', () => {
    expect(keychainStillRefused('darwin')).toMatch(/Quit Better University, open it again.*“Always Allow”/)
    expect(keychainStillRefused('win32')).not.toMatch(/Mac/)
  })

  it('does not claim a keychain is keeping details that are only in memory', () => {
    expect(detailsSavedMessage('ready')).toBe('Saved to your keychain.')
    expect(detailsSavedMessage('refused')).toMatch(/forgotten when you quit/)
    expect(detailsStorageSentence('ready')).toMatch(/encrypted by your operating system/)
    expect(detailsStorageSentence('refused')).toMatch(/memory only/)
    expect(detailsStorageSentence('refused')).not.toMatch(/encrypted/)
  })
})
