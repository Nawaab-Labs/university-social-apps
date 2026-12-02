import { describe, expect, it } from 'vitest'
import { asksForKeychainAccess, livesInSentence, noKeychainHelp, platformFromUserAgent, whereItLives } from '../src/shared/wording'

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
