// Breaks the protocol in the way the "mode" credential asks.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const result = (extra = {}) => ({ type: 'result', result: { schema_version: 1, errors: [], ...extra } })
const code = (id) => ({ type: 'code_request', request_id: id, image: 'aW52ZW50ZWQ=', mime: 'image/png', attempt: 1, max_attempts: 3 })
const stayAlive = () => setInterval(() => {}, 1000)

const modes = {
  crash: () => process.exit(7),
  silent: () => process.exit(0),
  oversized: () => {
    process.stdout.write('x'.repeat(4096))
    stayAlive()
  },
  chatty: () => {
    for (let i = 0; i < 200; i++) send({ type: 'stage', stage: 'academics' })
    stayAlive()
  },
  malformed: () => {
    process.stdout.write('this is not JSON\n')
    stayAlive()
  },
  badfield: () => {
    send({ type: 'progress', stage: 'academics', done: 'all', total: 2 })
    stayAlive()
  },
  unknown: () => {
    send({ type: 'from_a_later_version', anything: true })
    send(result())
  },
  invalidset: () =>
    send(result({ academics: { courses: [{ course_code: 'XX101', sem_id: 1, secret: 'x' }] }, academic_history: undefined, other: 1 })),
  halfvalid: () => send(result({ academics: { courses: [] }, academic_history: { semesters: [] } })),
  environment: () => {
    process.stderr.write('diagnostic noise\n'.repeat(20_000))
    send(result({ seen: { env: Object.keys(process.env), argv: process.argv.slice(2) } }))
  },
  twocodes: () => {
    send(code('1'))
    send(code('2'))
    stayAlive()
  },
  // Ignores "cancel" and SIGTERM, and starts two children that do too: one in
  // this process group, one outside it, as a browser driver starts Chrome.
  stubborn: () => {
    process.on('SIGTERM', () => {})
    const script = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"
    for (const detached of [false, process.platform !== 'win32']) {
      const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore', detached })
      send({ type: 'progress', stage: 'academics', done: child.pid, total: process.pid })
    }
    stayAlive()
  },
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  if (message.type === 'start') modes[message.credentials.mode]()
})
