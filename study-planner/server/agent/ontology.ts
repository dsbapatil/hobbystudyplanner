import { SEARCH_HORIZON_DAYS } from '../../shared/utils/rules'
import { MAX_CHANGES } from '../../shared/utils/changes'
import { DEFAULT_STUDENT_SETTINGS as DEFAULTS, MAX_ITEM_MINUTES } from '../../shared/utils/workload'

/**
 * The one place that describes the app's domain to Levi. `buildOntologyText` turns it into prompt text,
 * so edit the facts here and never in the prompt. Keep it in step with shared/types/planner.ts and shared/utils/rules.ts.
 */
export const APP_ONTOLOGY = {
  entities: {
    StudentProfile: 'name, schoolYear, locale (en/nl), subjects[], vocabLanguages[], notes, settings.',
    CalendarDayOverride: 'date -> dayType (school | weekend | vacation | rest) + session (normal | extended | max) + remark. Dates without one use the weekday default.',
    Exam: 'id, subject, title, examDate.',
    Topic: 'id, subject, name, study note. Something to learn; the note is lasting and belongs to the topic, not to one day.',
    StudyItem: '(task, one session on one day) id, scheduledDate, subject, kind (homework | vocab | exam_prep | revision), language (for vocab), topicOrSection, status, examId, estMinutes, description, notes.',
    Commitment: '(activity such as sports) id, name, minutes, and either a weekday (every week) or one date.',
    PlanningRule: '(the student\'s own rule) id, action (never | avoid | prefer), condition, remark.'
  },
  relations: [
    'Exam 1-n StudyItem: its linked exam_prep and revision tasks are its exam scope. Deleting an exam removes its unfinished tasks; finished ones stay as history.',
    'Exam n-n Topic: an exam covers topics, and the same topic can come back in a later exam.',
    'Topic 1-n StudyItem: several tasks can work on one topic and they share its study note.',
    'Vocab StudyItem -> Exam: not linked by id; the exam in the same language sets its last date.',
    'Commitment -> day: takes its minutes off that day\'s study time.',
    'PlanningRule -> StudyItem + day: says which tasks may, should rather not, or preferably go on which days.'
  ],
  days: [
    `Day sessions (defaults; the student's own settings are in the context): school normal = ${DEFAULTS.schoolSessionMinutes} min, weekend/vacation normal = ${DEFAULTS.weekendSessionMinutes} min, extended (school days near exams) = ${DEFAULTS.extendedSessionMinutes} min, day before exam = ${DEFAULTS.revisionDayMinutes} min, max (last resort) = ${DEFAULTS.maxSessionMinutes} min. Rest days have 0 capacity.`,
    'Day types: school, weekend, vacation, rest. Public holidays (25 Dec, 26 Dec, 1 Jan) default to rest.'
  ],
  kinds: {
    homework: `(${DEFAULTS.homeworkMinutes} min): added by the student, never created automatically; a day with unfinished homework cannot become a rest day; movable from its school day up to the day before the next school day. Overdue homework auto-parks.`,
    vocab: `(${DEFAULTS.vocabMinutes} min): one per non-rest day, rotated through vocabLanguages; movable up to and including that language's exam date. Overdue vocab auto-parks.`,
    exam_prep: `(${DEFAULTS.topicMinutes} min): linked to an exam, strictly BEFORE examDate; freely reshuffled by the engine.`,
    revision: `(${DEFAULTS.revisionMinutes} min): linked to an exam, fixed to the day before the exam; no other subject's exam prep goes on that day.`
  },
  statuses: {
    pending: 'to do',
    done: 'finished',
    spillover: 'not finished in time or no day left; stays on its old date, uses no study time; there is no separate list'
  },
  /** Never broken, also not with direct: true (checkPlacement in shared/utils/rules.ts). */
  hardRules: [
    'nothing in the past',
    'exam_prep/revision before exam',
    'revision on day before exam',
    'homework inside its window',
    'vocab up to language exam date',
    `max ${MAX_ITEM_MINUTES} min per task`
  ],
  /** Kept by the engine; skipped only when the student insists (propose with direct: true). */
  softRules: [
    'day session budget',
    'nothing on rest days',
    'student rules',
    'one subject per day',
    'revision day reserved',
    'topic order',
    'max one vocab per day'
  ],
  notes: [
    'Streak: consecutive non-rest days where all tasks are done; rest days and empty days protect the streak.',
    `Searches look at most ${SEARCH_HORIZON_DAYS} days ahead. Batch edits allow up to ${MAX_CHANGES} changes at once.`
  ]
} as const

const bullets = (lines: readonly string[]) => lines.map((l) => `- ${l}`)
const named = (group: Record<string, string>, sep: string) => Object.entries(group).map(([name, text]) => `- ${name}${sep}${text}`)

/** Compact, prompt-ready ontology reference injected into the system prompt. */
export function buildOntologyText(): string {
  const o = APP_ONTOLOGY
  return [
    '# Application ontology & planner rules (enforced by app code)',
    '## Entities',
    ...named(o.entities, ': '),
    '',
    '## Relationships',
    ...bullets(o.relations),
    '',
    '## Rules & invariants',
    ...bullets(o.days),
    ...named(o.kinds, ' '),
    `- Status: ${Object.entries(o.statuses).map(([name, text]) => `${name} (${text})`).join(', ')}.`,
    `- Hard rules (never broken): ${o.hardRules.join(', ')}.`,
    `- Soft rules (enforced by the engine): ${o.softRules.join(', ')}. No pinning.`,
    ...bullets(o.notes)
  ].join('\n')
}
