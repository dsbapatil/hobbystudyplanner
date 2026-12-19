import { SEARCH_HORIZON_DAYS } from '../../shared/utils/rules'
import { MAX_CHANGES, MAX_DAY_RANGE } from '../../shared/utils/changes'
import { DEFAULT_STUDENT_SETTINGS } from '../../shared/utils/workload'
import { INTENTS } from './types'


/**
 * Single-source-of-truth ontology of the Study Planner application for the agent.
 */
export const APP_ONTOLOGY = {
  entities: {
    StudentProfile: {
      fields: ['name', 'schoolYear', 'locale (en | nl)', 'subjects[]', 'vocabLanguages[]', 'notes', 'settings'],
      meaning: 'Student profile; notes contain preferences/difficulties; locale sets reply language.'
    },
    CalendarDayOverride: {
      fields: ['date (YYYY-MM-DD)', 'dayType (school | weekend | vacation | rest)', 'session (normal | extended | max)', 'remark'],
      meaning: 'Per-date override of weekday default (Mon-Fri=school, Sat-Sun=weekend, public holidays=rest). Rest days have 0 capacity.'
    },
    Exam: {
      fields: ['id', 'subject', 'title', 'examDate (YYYY-MM-DD)', 'color'],
      meaning: 'An upcoming or past test/exam. Linked exam_prep and revision tasks form its study scope.'
    },
    StudyItem: {
      fields: ['id', 'scheduledDate', 'subject', 'kind', 'language?', 'topicOrSection', 'status', 'examId?', 'description', 'notes', 'estMinutes'],
      meaning: 'One study session on one day.'
    },
    Proposal: {
      intents: INTENTS,
      meaning: 'Read-only agent output reviewed by the student before saving via Apply/Save.'
    }
  },
  kinds: {
    homework: 'Added by the student (80 min), never created automatically. A day with unfinished homework cannot become a rest day. Movable from its school day up to the day before the next school day. Overdue homework auto-parks as spillover.',
    vocab: 'One default per non-rest day (10 min), rotated across vocabLanguages. Movable up to and including that language\'s exam date. Overdue vocab auto-parks as spillover.',
    exam_prep: 'One per exam topic (40 min). Must be linked to an Exam and scheduled strictly BEFORE examDate. Freely reshuffled by the engine.',
    revision: 'Whole-subject revision (80 min). Fixed to the day before its exam, which is reserved for it (170 min session).'
  },
  statuses: {
    pending: 'Planned to do on scheduledDate; counts toward the day\'s minutes. If scheduledDate < today, it is overdue.',
    done: 'Completed; no longer counts toward the day\'s minutes; streak history.',
    spillover: 'Not finished in time, or no day left. Stays visible on its old date and uses no study time. There is no separate list.'
  },
  limits: {
    schoolNormalMinutes: DEFAULT_STUDENT_SETTINGS.schoolSessionMinutes,
    weekendNormalMinutes: DEFAULT_STUDENT_SETTINGS.weekendSessionMinutes,
    extendedMinutes: DEFAULT_STUDENT_SETTINGS.extendedSessionMinutes,
    maxMinutes: DEFAULT_STUDENT_SETTINGS.maxSessionMinutes,
    searchHorizonDays: SEARCH_HORIZON_DAYS,
    maxChangesPerProposal: MAX_CHANGES,
    maxDayRange: MAX_DAY_RANGE
  },
  invariants: [
    'Streak is computed from completed tasks; rest days and empty days never break the streak.',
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
    '- StudentProfile: name, schoolYear, locale (en/nl), subjects[], vocabLanguages[], notes, settings.',
    '- CalendarDayOverride: date -> dayType (school | weekend | vacation | rest) + session (normal | extended | max) + remark.',
    '- Exam: id, subject, title, examDate. Its linked exam_prep and revision tasks are its exam scope.',
    '- StudyItem (task): id, scheduledDate, subject, kind (homework | vocab | exam_prep | revision), language (for vocab), topicOrSection, status, examId, estMinutes, description, notes.',
    '',
    '## Rules & invariants',
    `- Day sessions: school normal = ${DEFAULT_STUDENT_SETTINGS.schoolSessionMinutes} min, weekend/vacation normal = ${DEFAULT_STUDENT_SETTINGS.weekendSessionMinutes} min, extended (school days near exams) = ${DEFAULT_STUDENT_SETTINGS.extendedSessionMinutes} min, day before exam = ${DEFAULT_STUDENT_SETTINGS.revisionDayMinutes} min, max (last resort) = ${DEFAULT_STUDENT_SETTINGS.maxSessionMinutes} min. Rest days have 0 capacity.`,
    '- Day types: school, weekend, vacation, rest. Public holidays (25 Dec, 26 Dec, 1 Jan) default to rest.',
    '- homework (80 min): added by the student, never created automatically; a day with unfinished homework cannot become a rest day; movable from its school day up to the day before the next school day. Overdue homework auto-parks.',
    '- vocab (10 min): one per non-rest day, rotated through vocabLanguages; movable up to and including that language\'s exam date. Overdue vocab auto-parks.',
    '- exam_prep (40 min): linked to an exam, strictly BEFORE examDate; freely reshuffled by the engine.',
    '- revision (80 min): linked to an exam, fixed to the day before the exam; no other subject\'s exam prep goes on that day.',
    '- Status: pending (to do), done, spillover (not finished in time or no day left; stays on its old date, uses no study time; there is no separate list).',
    '- Hard rules (never broken): nothing in the past, exam_prep/revision before exam, revision on day before exam, homework inside its window, vocab up to language exam date, max 240 min per task.',
    '- Soft rules (enforced by the engine): day session budget, nothing on rest days, student rules, one subject per day, revision day reserved, topic order, max one vocab per day. No override flag and no pinning.',
    '- Streak: consecutive non-rest days where all tasks are done; rest days and empty days protect the streak.',
    `- Searches look at most ${SEARCH_HORIZON_DAYS} days ahead. Batch edits allow up to ${MAX_CHANGES} changes at once.`
  ].join('\n')
}
