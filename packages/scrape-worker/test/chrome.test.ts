import { describe, expect, it } from 'vitest'
import { parsePackageIndex } from '../src/chrome.js'

const stanza = (name: string, filename: string) => `Package: ${name}\nVersion: 1\nFilename: ${filename}\nSHA256: ${'a'.repeat(64)}\n`

describe('the Chrome download', () => {
  it('takes the stable package only, from a path inside the repository', () => {
    const index = `${stanza('google-chrome-beta', 'pool/main/g/beta.deb')}\n${stanza('google-chrome-stable', 'pool/main/g/stable.deb')}`
    expect(parsePackageIndex(index)).toEqual({ filename: 'pool/main/g/stable.deb', sha256: 'a'.repeat(64) })
    expect(() => parsePackageIndex(stanza('google-chrome-stable', 'https://evil.example/x.deb'))).toThrow()
    expect(() => parsePackageIndex(stanza('google-chrome-stable', 'pool/../../x.deb'))).toThrow()
  })
})
