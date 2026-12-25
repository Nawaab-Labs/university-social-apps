import { copyFileSync } from 'node:fs'

// The manifest must sit beside the compiled adapter: the host starts it in the manifest's folder.
copyFileSync(new URL('../src/msrit/scraper.json', import.meta.url), new URL('../dist/msrit/scraper.json', import.meta.url))
