import { describe, expect, test } from 'vitest'
import { stageMessage } from '../src/managed/messages.js'

describe('stageMessage', () => {
  test('every pipeline stage replaces the previous progress message', () => {
    for (const stage of [
      'checking', 'login', 'dashboard', 'academics', 'email_verification',
      'mugshot', 'fee_profile', 'timetable', 'coe_calendar', 'academic_history', 'saving',
    ]) {
      expect(stageMessage(stage)).toMatch(/^(Checking|Connecting|Reading|Updating|Verifying|Saving)/)
    }
    expect(stageMessage('future_stage')).toBe('Updating your data…')
  })

  test('stage messages carry no count, because apps already show scraped/total', () => {
    for (const stage of ['login', 'dashboard', 'academics', 'timetable', 'saving', 'future_stage']) {
      expect(stageMessage(stage)).not.toMatch(/\d/)
    }
  })
})
