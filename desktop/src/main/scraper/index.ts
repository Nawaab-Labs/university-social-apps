import { scrape as libraryScrape } from 'msrit-scraper'
import type { ScrapeFunction } from './types'

export * from './errors'
export * from './types'

/**
 * The one place the app gets the library from (vendored tarball for now, the
 * npm package later; see the README). Everything else takes a `ScrapeFunction`
 * so tests can pass a fake.
 */
export const scrape: ScrapeFunction = (options) => libraryScrape(options) as ReturnType<ScrapeFunction>
