import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // The workspace package is used from its source, so nothing has to be built first.
  resolve: { alias: { '@university-social/scraper-host': fileURLToPath(new URL('../packages/scraper-host/src/index.ts', import.meta.url)) } },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
})
