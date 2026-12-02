import { createOcrClient as libraryCreateOcrClient, scrape as libraryScrape } from 'msrit-scraper'
import type { OcrClientFactory, ScrapeFunction } from './types'

export * from './errors'
export * from './types'

/**
 * The one place the app gets the exact npm package pinned in package.json
 * (see the README). Tests inject the scrape and OCR functions.
 */
export const scrape: ScrapeFunction = (options) => libraryScrape(options) as ReturnType<ScrapeFunction>
export const createOcrClient: OcrClientFactory = libraryCreateOcrClient
