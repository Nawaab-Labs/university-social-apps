import { gt, parse, prerelease, valid } from 'semver'

/**
 * The rules that decide whether the app offers an update (DESK-14). Pure, so the tests
 * run them without Electron.
 *
 * electron-updater's own GitHub provider reads the repository's release feed and expects
 * tags like `v1.2.3`. Ours are `desktop-v1.2.3` (this repository will hold other apps'
 * releases too), which that provider skips. So the app lists the releases itself, picks one
 * here, and then points electron-updater at that one release's files (a plain download
 * folder). electron-updater still downloads, checks the file's sha512 and hands it to the OS.
 */

/** The only repository the app ever asks for updates. */
export const RELEASES_API_URL = 'https://api.github.com/repos/Nawaab-Labs/university-social-apps/releases?per_page=30'

const DOWNLOAD_BASE = 'https://github.com/Nawaab-Labs/university-social-apps/releases/download/'
const PAGE_BASE = 'https://github.com/Nawaab-Labs/university-social-apps/releases/tag/'

/** Desktop tags only: `desktop-v` and a semantic version with no build metadata. */
const TAG = /^desktop-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/

/** The part of a GitHub release the policy needs. */
export interface ReleaseInfo {
  tag: string
  version: string
  /** GitHub's own pre-release flag. */
  prerelease: boolean
  /** Plain text for the student: the "What is new" section, or empty. */
  notes: string
}

/** The version in a desktop tag (`desktop-v0.1.0-test.9` gives `0.1.0-test.9`), or null for any other tag. */
export function versionFromTag(tag: unknown): string | null {
  if (typeof tag !== 'string') return null
  const match = TAG.exec(tag)
  const version = match?.[1]
  return version && valid(version) === version ? version : null
}

export function hasPrereleasePart(version: string): boolean {
  return (prerelease(version)?.length ?? 0) > 0
}

/** Where electron-updater finds `latest-mac.yml` or `latest-linux.yml` and the files they list. */
export function downloadFolderUrl(tag: string): string {
  if (versionFromTag(tag) === null) throw new Error('not a desktop release tag')
  return `${DOWNLOAD_BASE}${encodeURIComponent(tag)}`
}

/** The release page, for builds that cannot update themselves (a .deb install). */
export function releasePageUrl(tag: string): string {
  if (versionFromTag(tag) === null) throw new Error('not a desktop release tag')
  return `${PAGE_BASE}${encodeURIComponent(tag)}`
}

/**
 * Turn what GitHub's release list says into releases the policy can compare. Anything that is
 * not an object with the expected fields, a draft, or not a desktop tag is dropped.
 */
export function parseReleases(payload: unknown): ReleaseInfo[] {
  if (!Array.isArray(payload)) return []
  const releases: ReleaseInfo[] = []
  for (const item of payload) {
    if (typeof item !== 'object' || item === null) continue
    const raw = item as Record<string, unknown>
    const version = versionFromTag(raw.tag_name)
    if (raw.draft !== false || version === null || typeof raw.tag_name !== 'string') continue
    releases.push({
      tag: raw.tag_name,
      version,
      // Anything but a real `false` counts as a pre-release.
      prerelease: raw.prerelease !== false,
      notes: whatIsNew(typeof raw.body === 'string' ? raw.body : ''),
    })
  }
  return releases
}

/**
 * The newest release this version may update to, or null.
 *
 * - Never older or equal: the app does not go back (electron-updater's `allowDowngrade` stays off too).
 * - A test build (a version such as `0.1.0-test.7`) may move to the next test build or to a final
 *   release. A final build moves only to a final release: a pre-release is skipped even when its
 *   number is higher, so a student on a stable build is never handed a test build.
 */
export function pickRelease(currentVersion: string, releases: readonly ReleaseInfo[]): ReleaseInfo | null {
  if (valid(currentVersion) === null) return null
  const acceptPrerelease = hasPrereleasePart(currentVersion)
  let best: ReleaseInfo | null = null
  for (const release of releases) {
    if (!acceptPrerelease && (release.prerelease || hasPrereleasePart(release.version))) continue
    if (!gt(release.version, currentVersion)) continue
    if (best === null || gt(release.version, best.version)) best = release
  }
  return best
}

/** Whether electron-updater's answer is the release we picked and really is newer (a second check, not the first). */
export function confirmsPick(result: { isUpdateAvailable: boolean; updateInfo: { version: string } } | null, picked: ReleaseInfo, currentVersion: string): boolean {
  if (!result || !result.isUpdateAvailable) return false
  const found = parse(result.updateInfo.version)
  return found !== null && found.version === picked.version && gt(found, currentVersion)
}

const NOTES_LIMIT = 3000

/**
 * The "What is new" section of a release's text, as plain words: the workflow writes it from
 * `desktop/RELEASE_NOTES.md`. The rest of the release text (install steps, checksums) is not
 * news. Markdown marks are removed, links keep their words, and it is cut at a sensible length.
 */
export function whatIsNew(body: string): string {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const start = lines.findIndex((line) => /^#{1,3}\s*what is new\s*$/i.test(line.trim()))
  if (start === -1) return ''
  const section: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3}\s/.test(line.trim())) break
    section.push(line)
  }
  const text = section
    .join('\n')
    .replace(/<[^>]*>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text.length > NOTES_LIMIT ? `${text.slice(0, NOTES_LIMIT).trimEnd()}…` : text
}

export type UpdateMode =
  /** The app downloads and installs it (macOS zip, Linux AppImage). */
  | 'auto'
  /** The app only says a version is out and opens the release page (a .deb install cannot replace itself). */
  | 'manual'
  /** No updates: a development run, or a system with no update path yet. */
  | 'off'

export function updateMode(input: { packaged: boolean; platform: string; appImage: string | undefined }): UpdateMode {
  if (!input.packaged) return 'off'
  if (input.platform === 'darwin') return 'auto'
  if (input.platform === 'linux') return input.appImage ? 'auto' : 'manual'
  return 'off'
}

const MINUTE_MS = 60_000
const DEFAULT_WAIT_MS = 60 * MINUTE_MS
const MAX_WAIT_MS = 24 * 60 * MINUTE_MS

/**
 * How long to leave GitHub alone after it answered 403 or 429, from its own headers: `Retry-After`
 * (seconds, or a date) first, then `x-ratelimit-reset` (a Unix time in seconds). With neither, an hour.
 * Never less than a minute and never more than a day, so a wrong header cannot switch updates off for good.
 */
export function rateLimitWaitMs(retryAfter: string | null, resetAt: string | null, nowMs: number): number {
  let wait: number | null = null
  if (retryAfter !== null && retryAfter.trim() !== '') {
    const seconds = Number(retryAfter)
    const date = Date.parse(retryAfter)
    wait = Number.isFinite(seconds) ? seconds * 1000 : Number.isFinite(date) ? date - nowMs : null
  }
  if (wait === null && resetAt !== null && /^\d+$/.test(resetAt.trim())) wait = Number(resetAt) * 1000 - nowMs
  if (wait === null || !Number.isFinite(wait)) wait = DEFAULT_WAIT_MS
  return Math.min(Math.max(wait, MINUTE_MS), MAX_WAIT_MS)
}
