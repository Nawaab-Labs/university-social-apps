/**
 * Bootstrap stage: login, dashboard, email verification when required, and the
 * mandatory mugshot, in one portal session. Email verification runs before any
 * student data is written, so an unproven identity never creates a record.
 */
import msrit from 'msrit-scraper'
import { PortalAuthError } from 'msrit-scraper/errors'
import { createResults } from '../results.js'
import type { StageOptions } from './shared.js'

const { readDashboard, readFeeProfile, readPhoto } = msrit.readers

export interface BootstrapOptions extends StageOptions {
  jobId?: string
  batchedCourseResults?: unknown
  emailVerificationRequired?: boolean
  /** The server compares the email; this stage never holds the key. */
  verifyEmail?: (email: string) => Promise<boolean>
}

export async function runBootstrap({
  api,
  withPortalSession,
  usn,
  jobId,
  batchedCourseResults = false,
  sharedSession,
  dob,
  secondFactor,
  log = () => {},
  onStage = () => {},
  emailVerificationRequired = false,
  verifyEmail = async () => true,
  securityCodeRelay,
  waitHeartbeat,
}: BootstrapOptions) {
  const results = createResults(api)
  const { result, rateLimited } = await withPortalSession(
    { usn, dob, secondFactor, sharedSession, log, securityCodeRelay, waitHeartbeat },
    async (session) => {
      await onStage('login')
      await session.login()

      await onStage('dashboard')
      const { courses, studentName, program, semester, section } = await readDashboard(session)
      // Registration is cleared between semesters; an empty list is not a failure.
      if (courses.length === 0) {
        log('WARN', 'No courses registered on the portal; continuing with profile, FEE and mugshot.')
      }

      let feeProfile: Awaited<ReturnType<typeof readFeeProfile>> | null = null
      if (emailVerificationRequired) {
        await onStage('email_verification')
        feeProfile = await readFeeProfile(session)
        if (!feeProfile.email || !(await verifyEmail(feeProfile.email))) {
          // Generic wording: no hint about why it failed.
          throw new PortalAuthError('Verification failed')
        }
        log('INFO', 'Portal email verified against the claimed identity')
      }

      const userId = await results.upsertUser(usn, { name: studentName, program, semester, section, dob, secondFactor })
      await results.saveBootstrapCourses(userId, courses, { ...(jobId ? { jobId } : {}), batchedCourseResults })
      if (feeProfile) {
        await results.saveFeeProfile(userId, feeProfile)
      }

      await onStage('mugshot')
      // A missing photo (`mugshotMissing`) and a failure while fetching or
      // saving it (`mugshotInfraFailure`) are handled differently downstream.
      let buffer: Buffer | null | undefined
      try {
        buffer = await readPhoto(session)
      } catch (err) {
        const message = (err as Error).message
        log('ERROR', `Mugshot fetch failed: ${message}`)
        throw Object.assign(new Error(`Profile photo update failed: ${message}`), { mugshotInfraFailure: true })
      }
      if (!buffer) {
        log('WARN', 'No mugshot found on the portal for this student')
        throw Object.assign(new Error('Mugshot missing: no photo found on the portal'), { mugshotMissing: true })
      }
      let mugshotOutcome: string
      try {
        mugshotOutcome = await results.saveMugshot(userId, buffer)
        log('INFO', `Mugshot: ${mugshotOutcome}`)
      } catch (err) {
        const message = (err as Error).message
        log('ERROR', `Mugshot save failed: ${message}`)
        throw Object.assign(new Error(`Profile photo update failed: ${message}`), { mugshotInfraFailure: true })
      }

      // The server supplies the timestamp.
      await api.postResults({ usn: userId, bootstrap_complete: true })

      return { usn: userId, courseCount: courses.length, mugshotOutcome }
    },
  )

  return { rateLimited, ...result }
}
