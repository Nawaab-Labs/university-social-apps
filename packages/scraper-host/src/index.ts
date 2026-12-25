import { fileURLToPath } from 'node:url'

/** The folder of the built-in MSRIT scraper, for `runScraper({ manifestDir })`. */
export const msritScraperDir: string = fileURLToPath(new URL('./msrit/', import.meta.url))

export * from './bundle.js'
export * from './manifest.js'
export * from './protocol/codec.js'
export * from './protocol/messages.js'
export * from './run.js'
export { validateResult } from './validate.js'
export { ProcessTree } from './tree.js'
