// Preloaded into a worker process by the end-to-end test, and inherited by the
// stage processes it forks: a portal session that needs no browser or network,
// and a Chrome that "exists". Nothing outside this test loads it.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import msrit from 'msrit-scraper'

const existsSync = fs.existsSync
fs.existsSync = (file) => file === '/opt/google/chrome/chrome' || existsSync(file)
syncBuiltinESMExports()

msrit.createSession = async ({ credentials }) => ({
  raw: {
    // A student whose number ends in 999 never finishes logging in.
    login: () => (String(credentials.usn).endsWith('999') ? new Promise(() => setInterval(() => {}, 1000)) : Promise.resolve()),
    getFeeProfile: async () => ({ email: 'sample@example.test', mobile: '0000000000' }),
    close: async () => {},
  },
})
