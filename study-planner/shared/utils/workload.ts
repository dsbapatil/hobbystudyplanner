import type { IsoDate, ScheduleSnapshot, StudentSettings, StudyItem, StudySession, TaskKind } from '../types/planner'
import { addDays, weekday } from './dates'
import { effectiveDayType, effectiveSession } from './rules'

// Workload in minutes and study sessions (01-data-model.md & 03-scheduling-engine.md).

export const MIN_TOPIC_MINUTES = 30
export const MAX_TOPIC_MINUTES = 120
export const DEFAULT_ITEM_MINUTES = 40
/** Stored range for any item's est_minutes (DB CHECK). */
export const MIN_ITEM_MINUTES = 10
export const MAX_ITEM_MINUTES = 240

export const DEFAULT_STUDENT_SETTINGS: Required<StudentSettings> = {
  homeworkMinutes: 80,
  vocabMinutes: 10,
  topicMinutes: 40,
  revisionMinutes: 80,
  schoolSessionMinutes: 130,
  weekendSessionMinutes: 170,
  extendedSessionMinutes: 170,
  revisionDayMinutes: 170,
  maxSessionMinutes: 240,
  oneSubjectPerDay: true
}

/** Merges student settings with defaults from adaptive-study-scheduling-rules.md section 3. */
export function resolveSettings(settings?: StudentSettings): Required<StudentSettings> {
  if (!settings) return DEFAULT_STUDENT_SETTINGS
  return {
    homeworkMinutes: settings.homeworkMinutes ?? DEFAULT_STUDENT_SETTINGS.homeworkMinutes,
    vocabMinutes: settings.vocabMinutes ?? DEFAULT_STUDENT_SETTINGS.vocabMinutes,
    topicMinutes: settings.topicMinutes ?? DEFAULT_STUDENT_SETTINGS.topicMinutes,
    revisionMinutes: settings.revisionMinutes ?? DEFAULT_STUDENT_SETTINGS.revisionMinutes,
    schoolSessionMinutes: settings.schoolSessionMinutes ?? DEFAULT_STUDENT_SETTINGS.schoolSessionMinutes,
    weekendSessionMinutes: settings.weekendSessionMinutes ?? DEFAULT_STUDENT_SETTINGS.weekendSessionMinutes,
    extendedSessionMinutes: settings.extendedSessionMinutes ?? DEFAULT_STUDENT_SETTINGS.extendedSessionMinutes,
    revisionDayMinutes: settings.revisionDayMinutes ?? DEFAULT_STUDENT_SETTINGS.revisionDayMinutes,
    maxSessionMinutes: settings.maxSessionMinutes ?? DEFAULT_STUDENT_SETTINGS.maxSessionMinutes,
    oneSubjectPerDay: settings.oneSubjectPerDay ?? DEFAULT_STUDENT_SETTINGS.oneSubjectPerDay
  }
}

export function defaultMinutesForKind(kind: TaskKind, settings?: StudentSettings): number {
  const s = resolveSettings(settings)
  switch (kind) {
    case 'homework':
      return s.homeworkMinutes
    case 'vocab':
      return s.vocabMinutes
    case 'revision':
      return s.revisionMinutes
    case 'exam_prep':
      return s.topicMinutes
  }
}

/** Rounds to 5 minutes and clamps to 30..120 (non-finite input -> 40). */
export function clampTopicMinutes(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_ITEM_MINUTES
  return Math.min(MAX_TOPIC_MINUTES, Math.max(MIN_TOPIC_MINUTES, Math.round(n / 5) * 5))
}

/** Clamps any stored estimate to 10..240 (non-finite -> default 40). */
export function clampItemMinutes(n: unknown): number {
  const v = typeof n === 'number' ? n : Number(n)
  if (!Number.isFinite(v)) return DEFAULT_ITEM_MINUTES
  return Math.min(MAX_ITEM_MINUTES, Math.max(MIN_ITEM_MINUTES, Math.round(v)))
}

/** Minutes still to do on a date: only pending items count (done and spillover do not). */
export function dayLoadMinutes(date: IsoDate, snapshot: ScheduleSnapshot): number {
  let total = 0
  for (const i of snapshot.items) {
    if (i.scheduledDate === date && i.status === 'pending') total += i.estMinutes ?? DEFAULT_ITEM_MINUTES
  }
  return total
}

/** Total commitment minutes on a date (weekly + one-off). */
export function dayCommitmentsMinutes(date: IsoDate, snapshot: ScheduleSnapshot): number {
  let busy = 0
  const wd = weekday(date)
  for (const c of snapshot.commitments ?? []) {
    if (c.date === date || c.weekday === wd) busy += c.minutes
  }
  return busy
}

/** Is `date` the day before an upcoming exam, or holding a pending revision task? */
export function isRevisionDay(date: IsoDate, snapshot: ScheduleSnapshot): boolean {
  if (snapshot.items.some((i) => i.scheduledDate === date && isRevisionItem(i))) return true
  return snapshot.exams.some((e) => e.examDate > snapshot.today && addDays(e.examDate, -1) === date)
}

/** Session length in minutes before subtracting commitments. Rest days have 0. */
export function daySessionMinutes(
  date: IsoDate,
  snapshot: ScheduleSnapshot,
  sessionOverride?: StudySession
): number {
  const dayType = effectiveDayType(date, snapshot.overrides)
  if (dayType === 'rest') return 0
  const s = resolveSettings(snapshot.settings)
  const session = sessionOverride ?? effectiveSession(date, snapshot.overrides)
  if (session === 'max') return s.maxSessionMinutes
  if (session === 'extended') return s.extendedSessionMinutes
  if (isRevisionDay(date, snapshot)) return Math.max(s.revisionDayMinutes, dayType === 'school' ? s.schoolSessionMinutes : s.weekendSessionMinutes)
  return dayType === 'school' ? s.schoolSessionMinutes : s.weekendSessionMinutes
}

/**
 * Available study minutes on a day: session length minus commitments.
 * Rest days always have 0 capacity.
 */
export function dayBudgetMinutes(
  date: IsoDate,
  snapshot: ScheduleSnapshot,
  sessionOverride?: StudySession
): number {
  const sessionMin = daySessionMinutes(date, snapshot, sessionOverride)
  if (sessionMin === 0) return 0
  return Math.max(0, sessionMin - dayCommitmentsMinutes(date, snapshot))
}

/** Remaining study minutes on a day (0 when at or over capacity). */
export function dayFreeMinutes(
  date: IsoDate,
  snapshot: ScheduleSnapshot,
  sessionOverride?: StudySession
): number {
  return Math.max(0, dayBudgetMinutes(date, snapshot, sessionOverride) - dayLoadMinutes(date, snapshot))
}

/** Whole default-size topic sessions a day can still take within its minute budget. */
export function dayFreeSlots(date: IsoDate, snapshot: ScheduleSnapshot): number {
  const topicMin = resolveSettings(snapshot.settings).topicMinutes
  return Math.max(0, Math.floor(dayFreeMinutes(date, snapshot) / topicMin))
}

/** "One subject per day" (profile setting): exam prep of one subject is kept together. On unless switched off. */
export function oneSubjectPerDay(snapshot: ScheduleSnapshot): boolean {
  return resolveSettings(snapshot.settings).oneSubjectPerDay
}

// ---------- Task kind helpers ----------

export const VOCAB_MINUTES = DEFAULT_STUDENT_SETTINGS.vocabMinutes
const LANGUAGE_SUBJECT = /^(english|engels|dutch|nederlands|french|frans|fran[cç]ais|german|duits|deutsch|spanish|spaans|espa[nñ]ol|italian|italiaans|latin|latijn|greek|grieks)\b/i

export function isLanguageSubject(subject: string): boolean {
  return LANGUAGE_SUBJECT.test(subject.trim())
}

const REVISION_NAME = /revis|herhal|review/i

/** Does this topic name look like a whole-subject revision session? (Used for legacy/draft detection.) */
export function isRevisionName(name: string): boolean {
  return REVISION_NAME.test(name)
}

export type TaskType = 'vocab' | 'revision' | 'topic'

/** What kind of task a TaskKind or name describes. */
export function taskType(kindOrTopic: TaskKind | string): TaskType {
  if (kindOrTopic === 'revision') return 'revision'
  if (kindOrTopic === 'vocab') return 'vocab'
  if (kindOrTopic === 'exam_prep' || kindOrTopic === 'homework') return 'topic'
  if (isRevisionName(kindOrTopic)) return 'revision'
  // Only the planner's own vocab sessions: a topic about vocabulary ("Unit 4 vocabulary") is a normal topic.
  return isVocabPracticeName(kindOrTopic) ? 'vocab' : 'topic'
}

/** A pending revision task (explicit `kind === 'revision'`). */
export function isRevisionItem(i: Pick<StudyItem, 'kind' | 'status'>): boolean {
  return i.kind === 'revision' && i.status === 'pending'
}

/** A vocab task (explicit `kind === 'vocab'`). */
export function isVocabItem(i: Pick<StudyItem, 'kind'>): boolean {
  return i.kind === 'vocab'
}

/** Names of the short vocab sessions the planner adds for a language exam. They are saved as exam prep. */
export const VOCAB_TITLES = { en: 'Vocab practice', nl: 'Woordjes oefenen' } as const

/** A planned vocab session, not a topic that happens to be about vocabulary ("Unit 4 vocabulary"). */
export function isVocabPracticeName(name: string): boolean {
  return (Object.values(VOCAB_TITLES) as string[]).includes(name.trim())
}

/** A short vocab session (kind `vocab`, or the planned "Vocab practice" saved as exam prep). It is cancelled, never moved. */
export function isVocabSession(i: Pick<StudyItem, 'kind' | 'topicOrSection'>): boolean {
  return i.kind === 'vocab' || (i.kind !== 'homework' && isVocabPracticeName(i.topicOrSection))
}

/** Something to learn and keep notes on: not homework and not vocab practice. Used by the Notes and Exams pages. */
export function isStudyTopic(i: Pick<StudyItem, 'kind' | 'topicOrSection'>): boolean {
  return i.kind !== 'homework' && i.kind !== 'vocab' && !isVocabPracticeName(i.topicOrSection)
}

/** Dates that hold a pending revision task. A revision day belongs to that one subject. */
export function revisionDates(snapshot: ScheduleSnapshot): Set<IsoDate> {
  return new Set(snapshot.items.filter(isRevisionItem).map((i) => i.scheduledDate))
}
