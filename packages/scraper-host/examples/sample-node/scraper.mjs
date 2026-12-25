// A compatible scraper with no dependencies. It contacts nothing: every value is invented.
import { createInterface } from 'node:readline'

/** A 1x1 PNG standing in for a portal's security code picture. */
const IMAGE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()

/** The next message of a wanted type. Exits on "cancel" or when the host goes away. */
async function receive(wanted) {
  for (;;) {
    const { value, done } = await lines.next()
    if (done) process.exit(0)
    const message = JSON.parse(value)
    if (message.type === 'cancel') process.exit(0)
    if (message.type === wanted) return message
  }
}

const readers = {
  academics: () => ({
    courses: [
      {
        course_code: 'XX101',
        sem_id: 1,
        attendance: {
          percentage: 100,
          total_present: 1,
          total_absent: 0,
          still_to_go: null,
          records: [{ date: '2000-01-03', time_slot: null, status: 'Present' }],
        },
        cie: [{ component: 'IA1', marks_obtained: '18', marks_max: '20' }],
      },
    ],
  }),
  academic_history: () => ({
    cumulative: { credits_earned: 4, credits_remaining: 156, cgpa: 9 },
    backlogs: [],
    backlog_credits: 0,
    semesters: [
      {
        term: 'ODD Jan 2000',
        parity: 'odd',
        supplementary: false,
        year: 2000,
        month: 1,
        credits_registered: 4,
        credits_earned: 4,
        sgpa: 9,
        cgpa: null,
        courses: [],
      },
    ],
    portal_updated_on: null,
  }),
}

const start = await receive('start')
// start.credentials would be used to sign in. Never print or log them.
send({ type: 'stage', stage: 'login' })
send({ type: 'code_request', request_id: '1', image: IMAGE, mime: 'image/png', attempt: 1, max_attempts: 3 })
await receive('code')

const result = { schema_version: 1, errors: [] }
for (const [index, stage] of start.stages.entries()) {
  send({ type: 'stage', stage })
  result[stage] = readers[stage]()
  send({ type: 'progress', stage, done: index + 1, total: start.stages.length })
}
send({ type: 'result', result })
process.stdout.write('', () => process.exit(0))
