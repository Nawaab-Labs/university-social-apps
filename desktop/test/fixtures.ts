import type { Academics, AcademicHistory } from '../src/shared/datasets'

/** Invented sample data shaped like the two data sets. Not anyone's records. */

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
