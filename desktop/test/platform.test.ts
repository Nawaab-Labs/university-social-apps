import { describe, expect, it } from 'vitest'
import { isSameLocalPage } from '../src/main/platform'

const expected = 'file:///C:/Users/Student/AppData/Local/Programs/Better%20University/resources/app.asar/out/renderer/index.html'

describe('isSameLocalPage', () => {
  it('accepts the exact URL', () => {
    expect(isSameLocalPage(expected, expected, 'win32')).toBe(true)
  })

  it('on Windows, ignores the case of the drive letter and folders and the way spaces are written', () => {
    const reported = 'file:///c:/users/student/appdata/local/programs/better university/resources/app.asar/out/renderer/index.html'
    expect(isSameLocalPage(reported, expected, 'win32')).toBe(true)
  })

  it('on macOS and Linux, paths stay case-sensitive', () => {
    const a = 'file:///Applications/Better%20University.app/Contents/Resources/app.asar/out/renderer/index.html'
    expect(isSameLocalPage(a.replace('Applications', 'applications'), a, 'darwin')).toBe(false)
    expect(isSameLocalPage(a.replace('%20', ' '), a, 'darwin')).toBe(true)
  })

  it('refuses another page, a query, a fragment, another scheme and nothing', () => {
    expect(isSameLocalPage(expected.replace('index.html', 'other.html'), expected, 'win32')).toBe(false)
    expect(isSameLocalPage(`${expected}?x=1`, expected, 'win32')).toBe(false)
    expect(isSameLocalPage(`${expected}#x`, expected, 'win32')).toBe(false)
    expect(isSameLocalPage('https://example.com/index.html', expected, 'win32')).toBe(false)
    expect(isSameLocalPage('about:blank', expected, 'win32')).toBe(false)
    expect(isSameLocalPage('not a url', expected, 'win32')).toBe(false)
    expect(isSameLocalPage(undefined, expected, 'win32')).toBe(false)
  })

  it('refuses a file on another Windows drive', () => {
    expect(isSameLocalPage(expected.replace('C:', 'D:'), expected, 'win32')).toBe(false)
  })
})
