// The queue API, as far as the smoke test needs it. Every request is one line
// of JSON on stdout.
import { createServer } from 'node:http'

const queue = JSON.parse(process.env.QUEUE || '[]')
const log = (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`)

createServer((request, response) => {
  const chunks = []
  request.on('data', (chunk) => chunks.push(chunk))
  request.on('end', () => {
    const route = request.url
    const json = request.headers['content-type'] === 'application/json'
    log({ method: request.method, route, auth: request.headers.authorization || '', body: json ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null })
    const reply = (body, status = 200) => {
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(status === 204 ? undefined : JSON.stringify(body))
    }
    if (route === '/api/worker/pipeline/jobs/claim') {
      const job = queue.shift()
      return job ? reply({ job }) : reply(null, 204)
    }
    if (route === '/api/worker/pipeline/stats') return reply({ queued_ready: 3, running: 1, limit: 3, paused_until: null, desired_workers: 3, extra: 'dropped' })
    reply({})
  })
}).listen(8000, '0.0.0.0')
process.on('SIGTERM', () => process.exit(0))
