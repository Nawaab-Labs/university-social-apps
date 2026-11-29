// The vendored library ships no type declarations (see ../scraper/types.ts for the shapes the app relies on).
declare module 'msrit-scraper' {
  export function scrape(options: unknown): Promise<unknown>
}
