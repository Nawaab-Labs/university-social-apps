import { createStubScraper } from './stub'
import type { ScraperLibrary } from './types'

export * from './errors'
export * from './types'

/**
 * The one place the app gets its scraper from. DESK-08 replaces the stub with
 * the real `msrit-scraper` package here and nowhere else.
 */
export const scraper: ScraperLibrary = createStubScraper()
