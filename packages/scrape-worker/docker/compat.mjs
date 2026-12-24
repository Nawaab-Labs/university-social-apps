// The server starts Cloud Run executions by these paths (scrape-worker.md SW-06).
if (!process.env.SCRAPE_KIND && !process.env.SCRAPE_STAGES) {
  console.error('Set SCRAPE_KIND or SCRAPE_STAGES.')
  process.exit(1)
}
process.argv.splice(2, process.argv.length, 'managed')
await import('../packages/scrape-worker/dist/cli.js')
