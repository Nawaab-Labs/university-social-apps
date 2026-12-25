// A scraper that asks for a code and returns what was typed. No portal.
import { createInterface } from 'node:readline'

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  if (message.type === 'start') send({ type: 'code_request', request_id: '1', image: 'iVBORw0KGgo=', mime: 'image/png', attempt: 1, max_attempts: 3 })
  if (message.type === 'code') {
    send({ type: 'result', result: { schema_version: 1, errors: [], records: { typed: message.code } } })
    process.stdin.destroy()
  }
  if (message.type === 'cancel') process.exit(0)
})
