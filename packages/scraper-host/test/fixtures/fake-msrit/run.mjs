// The real adapter around a fake `scrape`: invented data, no browser, no portal.
import { runAdapter } from '../../../dist/msrit/adapter.js'

const history = {
  cumulative: { credits_earned: 4, credits_remaining: 156, cgpa: 9 },
  backlogs: [],
  backlog_credits: 0,
  semesters: [
    {
      term: 'ODD Jan 2000', parity: 'odd', supplementary: false, year: 2000, month: 1,
      credits_registered: 4, credits_earned: 4, sgpa: 9, cgpa: null, courses: [],
    },
  ],
  portal_updated_on: null,
}

async function scrape({ stages, onStage, onProgress, onSecurityCode }) {
  onStage('login')
  await onSecurityCode({ image: 'aW52ZW50ZWQ=', mime: 'image/png', attempt: 1, maxAttempts: 3 })
  const result = { schema_version: 1, errors: [], student: { name: 'Invented' } }
  for (const [index, stage] of stages.entries()) {
    onStage(stage)
    result[stage] = stage === 'academics' ? { courses: [{ course_code: 'XX101', sem_id: 1 }] } : history
    onProgress({ stage, done: index + 1, total: stages.length })
  }
  return result
}

void runAdapter(scrape, process.stdin, process.stdout).then(() => process.exit(0))
