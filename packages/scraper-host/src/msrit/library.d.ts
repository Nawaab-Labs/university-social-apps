// The npm package ships no type declarations; ./adapter.ts describes what is used.
declare module 'msrit-scraper' {
  const library: { scrape(options: unknown): Promise<unknown> }
  export default library
}
