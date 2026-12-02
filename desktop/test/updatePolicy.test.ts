import { describe, expect, it } from 'vitest'
import {
  confirmsPick,
  downloadFolderUrl,
  parseReleases,
  pickRelease,
  rateLimitWaitMs,
  releasePageUrl,
  updateMode,
  versionFromTag,
  whatIsNew,
  type ReleaseInfo,
} from '../src/main/updatePolicy'
import { releaseList } from './updateHelpers'

const release = (version: string, prerelease = false): ReleaseInfo => ({ tag: `desktop-v${version}`, version, prerelease, notes: '' })

describe('versionFromTag', () => {
  it('reads desktop tags and nothing else', () => {
    expect(versionFromTag('desktop-v0.1.0-test.9')).toBe('0.1.0-test.9')
    expect(versionFromTag('desktop-v1.2.3')).toBe('1.2.3')
    for (const other of ['v1.2.3', 'ios-v1.2.3', 'desktop-v1.2', 'desktop-v1.2.3+build', 'desktop-v01.2.3', 'desktop-v../x', 'xdesktop-v1.2.3', '', undefined, 7]) {
      expect(versionFromTag(other)).toBeNull()
    }
  })
})

describe('pickRelease', () => {
  it('moves a test build to the next test build', () => {
    const picked = pickRelease('0.1.0-test.7', [release('0.1.0-test.7', true), release('0.1.0-test.8', true)])
    expect(picked?.version).toBe('0.1.0-test.8')
  })

  it('takes the highest version, comparing test numbers as numbers', () => {
    const picked = pickRelease('0.1.0-test.7', [release('0.1.0-test.9', true), release('0.1.0-test.10', true), release('0.1.0-test.8', true)])
    expect(picked?.version).toBe('0.1.0-test.10')
  })

  it('moves a test build to a final release of the same number or higher', () => {
    expect(pickRelease('0.1.0-test.9', [release('0.1.0-test.9', true), release('0.1.0')])?.version).toBe('0.1.0')
    expect(pickRelease('0.1.0-test.9', [release('0.1.0', true), release('0.2.0')])?.version).toBe('0.2.0')
  })

  it('never offers the same version or an older one', () => {
    expect(pickRelease('0.1.0-test.8', [release('0.1.0-test.8', true)])).toBeNull()
    expect(pickRelease('0.1.0-test.8', [release('0.1.0-test.7', true), release('0.0.9')])).toBeNull()
    expect(pickRelease('1.0.0', [release('0.9.0'), release('1.0.0-test.1', true)])).toBeNull()
  })

  it('does not hand a test build to a student on a final build, even a higher one', () => {
    expect(pickRelease('1.0.0', [release('1.1.0-test.1', true)])).toBeNull()
    // The version has no test part but GitHub marks it a pre-release: still skipped.
    expect(pickRelease('1.0.0', [release('1.1.0', true)])).toBeNull()
    // A test part on a release GitHub did not flag: still skipped.
    expect(pickRelease('1.0.0', [release('1.1.0-rc.1', false)])).toBeNull()
    expect(pickRelease('1.0.0', [release('1.1.0-test.1', true), release('1.0.1')])?.version).toBe('1.0.1')
  })

  it('offers nothing for a version it cannot read, or an empty list', () => {
    expect(pickRelease('not-a-version', [release('1.0.0')])).toBeNull()
    expect(pickRelease('1.0.0', [])).toBeNull()
  })
})

describe('parseReleases', () => {
  it('keeps desktop releases that are not drafts, and reads the "What is new" section', () => {
    const parsed = parseReleases(
      releaseList(
        { tag: 'desktop-v0.1.0-test.9', body: 'Intro\n\n## What is new\n\n- Updates now ask first.\n\n## macOS\n\nInstall steps.' },
        { tag: 'desktop-v0.1.0-test.10', draft: true },
        { tag: 'ios-v1.0.0' },
        { tag: 'v3.0.0' },
        { tag: 'desktop-v1.0.0', prerelease: false, body: null },
      ),
    )
    expect(parsed).toEqual([
      { tag: 'desktop-v0.1.0-test.9', version: '0.1.0-test.9', prerelease: true, notes: '• Updates now ask first.' },
      { tag: 'desktop-v1.0.0', version: '1.0.0', prerelease: false, notes: '' },
    ])
  })

  it('survives anything else GitHub or a proxy might answer', () => {
    for (const payload of [null, {}, 'text', 42, [null, 7, 'x', {}, { tag_name: 5 }], [{ tag_name: 'desktop-v1.0.0' }]]) {
      expect(parseReleases(payload)).toEqual([])
    }
    // A missing `draft` or `prerelease` field is read the careful way: not offered as a draft, and treated as a pre-release.
    expect(parseReleases([{ tag_name: 'desktop-v1.0.0', draft: false }])).toMatchObject([{ prerelease: true }])
  })
})

describe('whatIsNew', () => {
  it('returns the section as plain text', () => {
    const body = '## What is new\r\n\r\n- **Update checks.** See [the page](https://x.test/a) and `code`.\r\n- <b>Fixes</b>\r\n\r\n\r\n\r\nMore.\r\n## Check the download\r\nhash'
    expect(whatIsNew(body)).toBe('• Update checks. See the page and code.\n• Fixes\n\nMore.')
  })

  it('is empty without the section, and cuts a very long one', () => {
    expect(whatIsNew('Only install steps.')).toBe('')
    expect(whatIsNew('')).toBe('')
    const long = whatIsNew(`## What is new\n${'word '.repeat(2000)}`)
    expect(long.length).toBeLessThanOrEqual(3001)
    expect(long.endsWith('…')).toBe(true)
  })
})

describe('addresses', () => {
  it('build the download folder and release page from a desktop tag only', () => {
    expect(downloadFolderUrl('desktop-v0.1.0-test.9')).toBe('https://github.com/Nawaab-Labs/university-social-apps/releases/download/desktop-v0.1.0-test.9')
    expect(releasePageUrl('desktop-v0.1.0-test.9')).toBe('https://github.com/Nawaab-Labs/university-social-apps/releases/tag/desktop-v0.1.0-test.9')
    expect(() => downloadFolderUrl('v1.0.0')).toThrow()
    expect(() => releasePageUrl('desktop-v1.0.0/../../x')).toThrow()
  })
})

describe('confirmsPick', () => {
  const picked = release('0.1.0-test.9', true)
  it('accepts only electron-updater agreeing on the same, newer version', () => {
    expect(confirmsPick({ isUpdateAvailable: true, updateInfo: { version: '0.1.0-test.9' } }, picked, '0.1.0-test.8')).toBe(true)
    expect(confirmsPick({ isUpdateAvailable: false, updateInfo: { version: '0.1.0-test.9' } }, picked, '0.1.0-test.8')).toBe(false)
    expect(confirmsPick({ isUpdateAvailable: true, updateInfo: { version: '0.1.0-test.5' } }, picked, '0.1.0-test.8')).toBe(false)
    expect(confirmsPick({ isUpdateAvailable: true, updateInfo: { version: '0.1.0-test.9' } }, picked, '0.1.0-test.9')).toBe(false)
    expect(confirmsPick({ isUpdateAvailable: true, updateInfo: { version: 'garbage' } }, picked, '0.1.0-test.8')).toBe(false)
    expect(confirmsPick(null, picked, '0.1.0-test.8')).toBe(false)
  })
})

describe('updateMode', () => {
  it('updates itself on macOS and in an AppImage, tells a .deb install where to download, and is off elsewhere', () => {
    expect(updateMode({ packaged: true, platform: 'darwin', appImage: undefined })).toBe('auto')
    expect(updateMode({ packaged: true, platform: 'linux', appImage: '/home/s/BU.AppImage' })).toBe('auto')
    expect(updateMode({ packaged: true, platform: 'linux', appImage: undefined })).toBe('manual')
    expect(updateMode({ packaged: true, platform: 'win32', appImage: undefined })).toBe('off')
    expect(updateMode({ packaged: false, platform: 'darwin', appImage: undefined })).toBe('off')
  })
})

describe('rateLimitWaitMs', () => {
  const NOW_MS = Date.parse('2026-12-03T10:00:00Z')
  it('reads Retry-After in seconds or as a date, then x-ratelimit-reset, then falls back to an hour', () => {
    expect(rateLimitWaitMs('120', null, NOW_MS)).toBe(120_000)
    expect(rateLimitWaitMs('Thu, 03 Dec 2026 10:10:00 GMT', null, NOW_MS)).toBe(600_000)
    expect(rateLimitWaitMs(null, String(NOW_MS / 1000 + 900), NOW_MS)).toBe(900_000)
    expect(rateLimitWaitMs('300', String(NOW_MS / 1000 + 900), NOW_MS)).toBe(300_000)
    expect(rateLimitWaitMs(null, null, NOW_MS)).toBe(3_600_000)
    expect(rateLimitWaitMs('soon', 'later', NOW_MS)).toBe(3_600_000)
  })
  it('stays between a minute and a day', () => {
    expect(rateLimitWaitMs('0', null, NOW_MS)).toBe(60_000)
    expect(rateLimitWaitMs('-50', null, NOW_MS)).toBe(60_000)
    expect(rateLimitWaitMs(null, String(NOW_MS / 1000 - 500), NOW_MS)).toBe(60_000)
    expect(rateLimitWaitMs('99999999', null, NOW_MS)).toBe(86_400_000)
  })
})
