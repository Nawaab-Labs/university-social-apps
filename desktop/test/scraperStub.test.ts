import { describe, expect, it, vi } from 'vitest'
import { PortalSecurityCodeError, ScraperError, scraper, type ScrapeOptions } from '../src/main/scraper'

const options = (overrides: Partial<ScrapeOptions> = {}): ScrapeOptions => ({
  credentials: { usn: 'TEST000XX00', password: 'x' },
  onSecurityCode: async () => '0000',
  stages: ['academics', 'academic_history'],
  ...overrides,
})

describe('scraper stub', () => {
  it('returns both pushable data sets for one login', async () => {
    const onStage = vi.fn()
    const result = await scraper.scrape(options({ onStage }))
    expect(result.schema_version).toBe(1)
    expect(result.errors).toEqual([])
    expect(result.academics?.courses.length).toBeGreaterThan(0)
    expect(result.academic_history?.semesters.length).toBeGreaterThan(0)
    expect(onStage.mock.calls).toEqual([
      ['academics', 'started'],
      ['academics', 'done'],
      ['academic_history', 'started'],
      ['academic_history', 'done'],
    ])
  })

  it('shapes academics like the schema: courses with attendance and CIE, nothing naming a student', async () => {
    const { academics } = await scraper.scrape(options({ stages: ['academics'] }))
    const course = academics!.courses[0]!
    expect(Object.keys(course).sort()).toEqual(['attendance', 'cie', 'course_code', 'sem_id'])
    expect(course.attendance!.records[0]).toEqual({ date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), time_slot: expect.any(String), status: expect.any(String) })
    expect(JSON.stringify(academics)).not.toMatch(/usn|email|mobile|dob|name/i)
  })

  it('shapes academic history like the schema', async () => {
    const { academic_history: history } = await scraper.scrape(options({ stages: ['academic_history'] }))
    expect(Object.keys(history!).sort()).toEqual(['backlog_credits', 'backlogs', 'cumulative', 'portal_updated_on', 'semesters'])
    expect(Object.keys(history!.cumulative).sort()).toEqual(['cgpa', 'credits_earned', 'credits_remaining'])
    expect(Object.keys(history!.semesters[0]!).sort()).toEqual(
      ['cgpa', 'courses', 'credits_earned', 'credits_registered', 'month', 'parity', 'sgpa', 'supplementary', 'term', 'year'].sort(),
    )
  })

  it('reports a stage it cannot read without losing the others', async () => {
    const result = await scraper.scrape(options({ stages: ['photo', 'academics'] }))
    expect(result.academics).toBeDefined()
    expect(result.errors).toEqual([{ stage: 'photo', code: 'stage_not_supported', message: expect.any(String) }])
  })

  it('gives a fresh copy each time, so a caller cannot change the next result', async () => {
    const first = await scraper.scrape(options({ stages: ['academics'] }))
    first.academics!.courses.length = 0
    const second = await scraper.scrape(options({ stages: ['academics'] }))
    expect(second.academics!.courses.length).toBeGreaterThan(0)
  })

  it('needs open and login before reading, like the real session', async () => {
    const session = scraper.createSession(options())
    await expect(session.readAcademics()).rejects.toBeInstanceOf(ScraperError)
    await expect(session.login()).rejects.toBeInstanceOf(ScraperError)
    await session.open()
    await session.login()
    expect((await session.readAcademics()).courses.length).toBeGreaterThan(0)
    await session.close()
  })

  it('has error classes with stable codes', () => {
    expect(new PortalSecurityCodeError('timeout').code).toBe('security_code')
    expect(new PortalSecurityCodeError('timeout').reason).toBe('timeout')
  })
})
