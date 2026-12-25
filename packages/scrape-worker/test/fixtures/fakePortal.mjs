// Preloaded into a worker process by the end-to-end test, and inherited by the
// stage processes it forks: a portal session that needs no browser or network,
// and a Chrome that "exists". Nothing outside this test loads it.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import msrit from 'msrit-scraper'

const existsSync = fs.existsSync
fs.existsSync = (file) => file === '/opt/google/chrome/chrome' || existsSync(file)
syncBuiltinESMExports()

// The last three digits of the student number say how a login goes:
// 999 never finishes; 998 fails, and 997 succeeds, 300 ms after SIGTERM.
function login(usn) {
  const hang = () => new Promise(() => setInterval(() => {}, 1000))
  const afterStop = (settle) => new Promise((resolve, reject) => {
    const alive = setInterval(() => {}, 1000)
    process.once('SIGTERM', () => setTimeout(() => { clearInterval(alive); settle(resolve, reject) }, 300))
  })
  if (usn.endsWith('999')) return hang()
  if (usn.endsWith('998')) return afterStop((_, reject) => reject(new Error('The portal connection closed.')))
  if (usn.endsWith('997')) return afterStop((resolve) => resolve())
  return Promise.resolve()
}

msrit.createSession = async ({ credentials }) => {
  let once
  return {
    raw: {
      // One portal login, however many stages share the session.
      login: () => (once ??= login(String(credentials.usn))),
      getDashboard: async () => ({ courses: [] }),
      getFeeProfile: async () => ({ email: 'sample@example.test', mobile: '0000000000' }),
      close: async () => {},
    },
  }
}
