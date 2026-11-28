import type { Academics, AcademicHistory } from '../../shared/datasets'
import { ScraperError } from './errors'
import type {
  PortalSession,
  ScrapeError,
  ScrapeOptions,
  ScrapeResult,
  ScraperLibrary,
  SessionOptions,
  StageName,
} from './types'

/**
 * Stand-in for the `msrit-scraper` package (DESK-08 replaces it). It never
 * opens a browser and never contacts the portal; it returns invented sample
 * data shaped like the `academics` and `academic_history` data sets. Course
 * codes, names and marks here are made up, not anyone's records.
 */

export function sampleAcademics(): Academics {
  return {
    courses: [
      {
        course_code: 'XX101',
        sem_id: 9001,
        attendance: {
          percentage: 80,
          total_present: 8,
          total_absent: 2,
          still_to_go: 10,
          records: [
            { date: '2026-01-05', time_slot: '09:00-10:00', status: 'Present' },
            { date: '2026-01-06', time_slot: '09:00-10:00', status: 'Absent' },
            { date: '2026-01-07', time_slot: null, status: 'Present' },
          ],
        },
        cie: [
          { component: 'IA1', marks_obtained: '18', marks_max: '25' },
          { component: 'IA2', marks_obtained: 'AB', marks_max: '25' },
        ],
      },
      {
        course_code: 'XX102',
        sem_id: 9002,
        attendance: {
          percentage: 100,
          total_present: 4,
          total_absent: 0,
          still_to_go: null,
          records: [{ date: '2026-01-05', time_slot: '10:00-11:00', status: 'Present' }],
        },
        cie: [],
      },
    ],
  }
}

export function sampleAcademicHistory(): AcademicHistory {
  return {
    cumulative: { credits_earned: 40, credits_remaining: 120, cgpa: 8.1 },
    backlogs: [
      {
        course_code: 'XX001',
        course_kind: 'theory',
        course_name: 'Sample Backlog Course',
        credits: 3,
        attempts: 1,
      },
    ],
    backlog_credits: 3,
    semesters: [
      {
        term: 'ODD Feb 2026',
        parity: 'odd',
        supplementary: false,
        year: 2026,
        month: 2,
        credits_registered: 22,
        credits_earned: 19,
        sgpa: 8.1,
        cgpa: null,
        courses: [
          {
            course_code: 'XX101',
            course_name: 'Sample Course One',
            credits_registered: 4,
            credits_earned: 4,
            gpa: 9,
            grade: 'A',
            audited: false,
          },
          {
            course_code: 'XX900',
            course_name: 'Sample Audit Course',
            credits_registered: null,
            credits_earned: null,
            gpa: null,
            grade: null,
            audited: true,
          },
        ],
      },
    ],
    portal_updated_on: '2026-02-20',
  }
}

class StubSession implements PortalSession {
  private opened = false
  private loggedIn = false

  constructor(readonly options: SessionOptions) {}

  async open(): Promise<void> {
    this.opened = true
  }

  async login(): Promise<void> {
    if (!this.opened) throw new StubUsageError('login() before open()')
    this.loggedIn = true
  }

  async readAcademics(): Promise<Academics> {
    this.requireLogin()
    return sampleAcademics()
  }

  async readAcademicHistory(): Promise<AcademicHistory> {
    this.requireLogin()
    return sampleAcademicHistory()
  }

  async close(): Promise<void> {
    this.opened = false
    this.loggedIn = false
  }

  private requireLogin(): void {
    if (!this.loggedIn) throw new StubUsageError('read before login()')
  }
}

class StubUsageError extends ScraperError {
  readonly code = 'stub_usage'
}

async function scrape(options: ScrapeOptions): Promise<ScrapeResult> {
  const session = new StubSession(options)
  const result: ScrapeResult = { schema_version: 1, errors: [] }
  await session.open()
  try {
    await session.login()
    let done = 0
    for (const stage of options.stages) {
      options.onStage?.(stage, 'started')
      try {
        await readStage(session, stage, result)
        options.onStage?.(stage, 'done')
      } catch (error) {
        options.onStage?.(stage, 'failed')
        result.errors.push(toScrapeError(stage, error))
      }
      options.onProgress?.(++done, options.stages.length)
    }
  } finally {
    await session.close()
  }
  return result
}

async function readStage(session: StubSession, stage: StageName, result: ScrapeResult): Promise<void> {
  if (stage === 'academics') result.academics = await session.readAcademics()
  else if (stage === 'academic_history') result.academic_history = await session.readAcademicHistory()
  else throw new StageNotSupportedError(stage)
}

class StageNotSupportedError extends ScraperError {
  readonly code = 'stage_not_supported'
  constructor(stage: StageName) {
    super(`the stub scraper does not read ${stage}`)
  }
}

function toScrapeError(stage: StageName, error: unknown): ScrapeError {
  if (error instanceof ScraperError) return { stage, code: error.code, message: error.message }
  return { stage, code: 'unknown', message: error instanceof Error ? error.message : 'unknown error' }
}

export function createStubScraper(): ScraperLibrary {
  return {
    createSession: (options) => new StubSession(options),
    scrape,
  }
}
