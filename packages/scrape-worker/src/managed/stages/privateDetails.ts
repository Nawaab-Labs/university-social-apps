/**
 * private_details stage: the FEE fields not collected during bootstrap, on its
 * own portal session.
 */
import msrit from 'msrit-scraper'
import { createResults } from '../results.js'
import type { StageOptions } from './shared.js'

const { readFeeProfile } = msrit.readers

export async function runPrivateDetails({
  api,
  withPortalSession,
  usn,
  dob,
  secondFactor,
  sharedSession,
  log = () => {},
  onStage = () => {},
  securityCodeRelay,
  waitHeartbeat,
}: StageOptions & { batchedCourseResults?: unknown }) {
  const results = createResults(api)
  const { rateLimited } = await withPortalSession(
    { usn, dob, secondFactor, sharedSession, log, securityCodeRelay, waitHeartbeat },
    async (session) => {
      await onStage('login')
      await session.login()

      await onStage('fee_profile')
      const profile = await readFeeProfile(session)
      await results.saveFeeProfile(usn, profile)
      return profile
    },
  )

  return { rateLimited, usn }
}
