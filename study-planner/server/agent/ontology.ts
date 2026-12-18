import { DAILY_SLOT_CAP, SEARCH_HORIZON_DAYS } from '../../shared/utils/rules'
import { MAX_CHANGES, MAX_DAY_RANGE, MAX_SLOTS_LIMIT } from '../../shared/utils/changes'
import { INTENTS } from './types'

export const SLOT_MINUTES = 40
export const CAP_HOURS = Math.round((DAILY_SLOT_CAP * SLOT_MINUTES) / 60)

/**
 * Single-source-of-truth ontology of the Study Planner application for the agent.
 * Derived directly from shared/types/planner.ts, shared/utils/rules.ts, and shared/utils/changes.ts
 * so the agent's mental model cannot drift from the app's enforced rules.
 */
export const APP_ONTOLOGY = {
  entities: {
    StudentProfile: {
      fields: ['name', 'schoolYear', 'locale (en | nl)', 'subjects[]', 'notes'],
      meaning: 'Single student profile; notes contain preferences/difficulties; locale sets reply language.'
    },
    CalendarDayOverride: {
      fields: ['date (YYYY-MM-DD)', 'dayType (school | weekend | vacation)', 'maxSlots (0..20)'],
      meaning: `Per-date override of weekday default (Mon-Fri=school, Sat-Sun=weekend) and planned load (soft budget = maxSlots x 40 min, default ${DAILY_SLOT_CAP}). maxSlots=0 is a streak-safe rest day.`
    },
    Exam: {
      fields: ['id', 'subject', 'title', 'examDate (YYYY-MM-DD)', 'color'],
      meaning: 'An upcoming or past test/exam. Linked exam_prep items form its study scope.'
    },
    StudyItem: {
      fields: ['id', 'scheduledDate', 'subject', 'category', 'topicOrSection', 'status', 'examId?', 'notes'],
      meaning: `One ~${SLOT_MINUTES}-minute study session with an optional per-item markdown notebook (notes).`
    },
    Proposal: {
      intents: INTENTS,
      meaning: 'Read-only agent output reviewed by the student before saving via Apply/Save.'
    }
  },
  categories: {
    homework: 'Allowed on any day type, including vacation. Fixed to its date, NEVER moved or reshuffled by the app. Required for day completion/streak. Overdue homework auto-parks as spillover.',
    next_day_prep: 'Allowed on school and weekend days (NOT vacation). Optional (never needed for day completion/streak), never moved. Overdue prep auto-parks as spillover.',
    exam_prep: 'Allowed on ANY day type (including vacation). Must be linked to an Exam and scheduled strictly BEFORE examDate. The ONLY category that can be moved or reshuffled.'
  },
  statuses: {
    pending: 'Planned to do on scheduledDate; counts toward the day\'s minutes. If scheduledDate < today, it is overdue.',
    done: 'Completed; no longer counts toward the day\'s minutes; streak history.',
    spillover: 'Parked on the catch-up list; keeps its original date for history and uses no study time.'
  },
  limits: {
    defaultSessionsPerDay: DAILY_SLOT_CAP,
    slotMinutes: SLOT_MINUTES,
    capHours: CAP_HOURS,
    searchHorizonDays: SEARCH_HORIZON_DAYS,
    maxChangesPerProposal: MAX_CHANGES,
    maxSlotsLimit: MAX_SLOTS_LIMIT,
    maxDayRange: MAX_DAY_RANGE
  },
  invariants: [
    'Streak is computed from completed required items (homework + exam_prep); rest days (maxSlots=0) and empty days never break the streak.',
    'Server never computes "today"; all dates are local YYYY-MM-DD provided by the client.',
    'Agent has NO write tools; every change is a proposal the student reviews and confirms.',
    'For new exam plans, agent splits and orders topics; deterministic code assigns all dates.'
  ]
} as const

/** Compact, prompt-ready ontology reference injected into the system prompt. */
export function buildOntologyText(): string {
  return [
    '# Application ontology & planner rules (enforced by app code)',
    '## Entities & relationships',
    '- StudentProfile: name, schoolYear, locale (en/nl), subjects[], notes (student preferences).',
    `- CalendarDayOverride: date -> dayType (school | weekend | vacation) + maxSlots (the day\'s planned load: budget = maxSlots x ${SLOT_MINUTES} minutes, default ${DAILY_SLOT_CAP}; 0 = streak-safe rest day).`,
    '- Exam: id, subject, title, examDate. Its linked exam_prep StudyItems are its exam scope.',
    `- StudyItem: id, scheduledDate, subject, category, topicOrSection (~${SLOT_MINUTES} min), status, examId (for exam_prep), notes (markdown notebook).`,
    '',
    '## Rules & invariants',
    `- There is NO hard limit of tasks per day. Each day has a soft study budget in minutes (default about ${CAP_HOURS} hours = ${DAILY_SLOT_CAP * SLOT_MINUTES} min; maxSlots x ${SLOT_MINUTES}; 0 = rest day). Judge by minutes and context; a heavy day is allowed but you should make room or ask. Parked ("spillover") items use no study time.`,
    '- Day types: school, weekend, vacation. The context shows each day\'s type; individual days can be overridden.',
    '- homework: allowed on any day, also on vacation days. It is fixed to its own day and is NEVER moved or rescheduled by the app or by you on your own. Overdue homework is parked automatically by the app.',
    '- next_day_prep: allowed on school days and weekends (not on vacation days), optional, never moved. Not needed to finish a day or keep a streak.',
    '- exam_prep: any day type, linked to an exam, must be strictly BEFORE the exam date. It is the only category that can be rescheduled.',
    '- Status: pending (to do), done, spillover (parked on the catch-up list).',
    '- The student may break any planning rule when they ask for it: propose_changes still makes the card, with a warning and a "do it anyway" choice. What they insisted on is pinned and is left alone afterwards.',
    '- Overdue = pending with a date before today.',
    '- Streak: consecutive days where all required items (homework + exam_prep) are done; rest days (0 slots) and empty days protect the streak.',
    '- A revision day (a whole-subject revision session, about 2 hours) is for that one subject: no other exam prep goes on it.',
    `- Exam plans: you only choose and order the topics (one ~${SLOT_MINUTES}-minute session each). Code assigns the dates. You never choose dates for exam plans.`,
    '',
    '## How the scheduling engine works',
    '- You never work out dates or knock-on effects. You pass what the student wants to find_options or a propose_* tool; the engine applies it, checks the whole agenda and returns agenda_check.',
    '- It checks on every change: study work on or after its test, study work on a day without studying, a revision session that no longer sits right before its test, and days that get fuller than the student\'s budget.',
    '- It repairs by moving exam prep to the nearest suitable day before its test. It never moves homework, finished work, or a session the student just placed themselves.',
    '- agenda_check.status: clean = nothing else affected; fixed = knock-on moves are already on the card; tight = works but some days get heavy; doesnt_fit = no valid way, talk to the student.',
    '- agenda_check.status needs_override = what they asked for breaks a planning rule; see agenda_check.warnings.',
    '- Your part is the human part: understand what they mean and how they feel, pick between valid options using what you know about them, and ask when it is a gray area.',
    '',
    '## Settings the engine uses, different per student',
    `- Study time per kind of day and per weekday, in sessions of ${SLOT_MINUTES} minutes (0 = never study then).`,
    '- revisionMinutes: how long the revision before a test is.',
    '- oneSubjectPerDay (on unless the student turned it off, also a switch on their profile page): exam prep of one subject is kept together on its own days whenever it fits.',
    '- The current values are in the context. When a student tells you something lasting that changes them ("I can only do an hour on school days", "one subject a day please"), propose propose_changes set_constraints. The engine then rebalances the agenda on the same card.',
    `- Searches look at most ${SEARCH_HORIZON_DAYS} days ahead. Batch edits (propose_changes) allow up to ${MAX_CHANGES} changes at once.`
  ].join('\n')
}
