import { resolve } from 'node:path'
import { defineConfig, loadEnv } from 'electron-vite'

export default defineConfig(({ mode }) => {
  // The Google "Desktop app" client (DS-04). CI passes both as environment variables; a developer
  // keeps them in an untracked `desktop/.env` (see `.env.example`). A build without them still
  // builds, and the app then says sign-in is not available. Environment variables win over `.env`.
  const env = loadEnv(mode, __dirname, 'GOOGLE_DESKTOP_')
  return {
    main: {
      // Main process only: the window never gets the client or its secret.
      define: {
        __GOOGLE_DESKTOP_CLIENT_ID__: JSON.stringify(env.GOOGLE_DESKTOP_CLIENT_ID ?? ''),
        __GOOGLE_DESKTOP_CLIENT_SECRET__: JSON.stringify(env.GOOGLE_DESKTOP_CLIENT_SECRET ?? ''),
      },
      // The workspace package is compiled into the main bundle from its source.
      resolve: { alias: { '@university-social/scraper-host': resolve(__dirname, '../packages/scraper-host/src/index.ts') } },
      build: { rollupOptions: { input: { index: resolve(__dirname, 'src/main/index.ts') } } },
    },
    preload: {
      build: { rollupOptions: { input: { index: resolve(__dirname, 'src/preload/index.ts') } } },
    },
    renderer: {
      root: resolve(__dirname, 'src/renderer'),
      build: { rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html') } } },
    },
  }
})
