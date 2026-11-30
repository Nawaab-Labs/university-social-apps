/**
 * Opens the Google sign-in page in the student's own browser (never in a
 * window of this app). It will open nothing but Google's authorization
 * address, whatever it is handed.
 */
export function createBrowserOpener(open: (url: string) => Promise<void>): (url: string) => Promise<void> {
  return async (url) => {
    if (!url.startsWith('https://accounts.google.com/o/oauth2/v2/auth?')) throw new Error('refusing to open an address that is not the Google sign-in page')
    await open(url)
  }
}
