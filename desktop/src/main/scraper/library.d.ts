// The installed npm package ships no type declarations (see ./types.ts for the shapes the app relies on).
declare module 'msrit-scraper' {
  export function scrape(options: unknown): Promise<unknown>
  export function createOcrClient(options: { endpoint: string }): (request: {
    image: string
    mime: string
    signal?: AbortSignal
  }) => Promise<string | null>
}
