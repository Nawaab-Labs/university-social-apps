import { describe, expect, it, vi } from 'vitest'
import { createBrowserOpener } from '../src/main/google/browser'
import { authorizationUrl } from '../src/main/google/signIn'

describe('browser opener', () => {
  const good = authorizationUrl({ clientId: 'c', redirectUri: 'http://127.0.0.1:1/callback', state: 's', nonce: 'n', challenge: 'x' })

  it('opens Google\'s sign-in address in the system browser', async () => {
    const open = vi.fn(async () => undefined)
    await createBrowserOpener(open)(good)
    expect(open).toHaveBeenCalledExactlyOnceWith(good)
  })

  it('opens nothing else', async () => {
    const open = vi.fn(async () => undefined)
    const opener = createBrowserOpener(open)
    for (const url of [
      'https://evil.example/o/oauth2/v2/auth?x=1',
      'https://accounts.google.com.evil.example/o/oauth2/v2/auth?x=1',
      'http://accounts.google.com/o/oauth2/v2/auth?x=1',
      'file:///etc/passwd',
      'https://accounts.google.com/other',
      '',
    ]) {
      await expect(opener(url)).rejects.toThrow()
    }
    expect(open).not.toHaveBeenCalled()
  })
})
