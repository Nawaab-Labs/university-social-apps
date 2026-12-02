import { fileURLToPath } from 'node:url'

/**
 * Small pure helpers whose answer depends on the operating system, kept apart
 * from Electron so tests can run them for every platform on any machine.
 */

/**
 * True when two `file:` URLs name the same page. Chromium may report a local
 * URL slightly differently from the one Node built (percent-encoding, the case
 * of a Windows drive letter or folder names), and Windows file names ignore
 * case, so compare as paths there. Anything with a query or fragment, or that
 * is not a plain `file:` URL, never matches.
 */
export function isSameLocalPage(candidate: string | undefined, expected: string, platform: NodeJS.Platform = process.platform): boolean {
  if (candidate === undefined) return false
  if (candidate === expected) return true
  try {
    const url = new URL(candidate)
    if (url.protocol !== 'file:' || url.search !== '' || url.hash !== '') return false
    const fold = (path: string): string => (platform === 'win32' ? path.toLowerCase() : path)
    return fold(fileURLToPath(url, { windows: platform === 'win32' })) === fold(fileURLToPath(expected, { windows: platform === 'win32' }))
  } catch {
    return false
  }
}
