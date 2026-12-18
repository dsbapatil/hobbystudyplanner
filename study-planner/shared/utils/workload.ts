import type { IsoDate, ScheduleSnapshot, StudyItem } from '../types/planner'
import { weekday } from './dates'
import { isNoStudyDay, maxSlotsFor } from './rules'

// Workload in minutes: used to place new exam topics where there is room, not just where a slot is free.

export const MIN_TOPIC_MINUTES = 30
export const MAX_TOPIC_MINUTES = 120
export const DEFAULT_ITEM_MINUTES = 40
/** Stored range for any item's est_minutes (DB CHECK). */
export const MIN_ITEM_MINUTES = 15
export const MAX_ITEM_MINUTES = 240

/** Rounds to 5 minutes and clamps to 30..120 (non-finite input -> 45). */
export function clampTopicMinutes(n: number): number {
  if (!Number.isFinite(n)) return 45
  return Math.min(MAX_TOPIC_MINUTES, Math.max(MIN_TOPIC_MINUTES, Math.round(n / 5) * 5))
}

/** Clamps any stored estimate to 15..240 (non-finite -> default 40). */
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

/**
 * Roughly how many minutes of study suit a day: its sessions times 40, minus activities that day.
 * A guideline. 0 does not mean the day is off limits; that is isNoStudyDay.
 */
export function dayBudgetMinutes(date: IsoDate, snapshot: ScheduleSnapshot): number {
  let busy = 0
  for (const c of snapshot.commitments ?? []) if (c.date === date || c.weekday === weekday(date)) busy += c.minutes
  return Math.max(0, maxSlotsFor(date, snapshot.overrides, snapshot.defaultSlots) * DEFAULT_ITEM_MINUTES - busy)
}

/** Whole default-size sessions a day can still take within its minute budget (0 when at/over budget or on a rest day). */
export function dayFreeSlots(date: IsoDate, snapshot: ScheduleSnapshot): number {
  return Math.max(0, Math.floor((dayBudgetMinutes(date, snapshot) - dayLoadMinutes(date, snapshot)) / DEFAULT_ITEM_MINUTES))
}

export function isRestBudget(date: IsoDate, snapshot: ScheduleSnapshot): boolean {
  return isNoStudyDay(date, snapshot)
}

/** "One subject per day" (profile setting): exam prep of one subject is kept together. On unless switched off. */
export function oneSubjectPerDay(snapshot: ScheduleSnapshot): boolean {
  return snapshot.defaultSlots?.oneSubjectPerDay !== 0
}

// ---------- Vocab practice ----------

export const VOCAB_MINUTES = 15
const VOCAB_NAME = /vocab|woordjes/i
const LANGUAGE_SUBJECT = /^(english|engels|dutch|nederlands|french|frans|fran[cç]ais|german|duits|deutsch|spanish|spaans|espa[nñ]ol|italian|italiaans|latin|latijn|greek|grieks)\b/i

export function isVocabName(name: string): boolean {
  return VOCAB_NAME.test(name)
}

export function isLanguageSubject(subject: string): boolean {
  return LANGUAGE_SUBJECT.test(subject.trim())
}

// ---------- Revision sessions ----------

const REVISION_NAME = /revis|herhal|review/i

/** Does this topic name look like a whole-subject revision session? */
export function isRevisionName(name: string): boolean {
  return REVISION_NAME.test(name)
}

export type TaskType = 'vocab' | 'revision' | 'topic'

/** What kind of task a name describes (`task.type` in rule conditions). */
export function taskType(topic: string): TaskType {
  if (isRevisionName(topic)) return 'revision'
  return isVocabName(topic) ? 'vocab' : 'topic'
}

/** A pending revision item (exam_prep named like a revision). */
export function isRevisionItem(i: Pick<StudyItem, 'category' | 'topicOrSection' | 'status'>): boolean {
  return i.category === 'exam_prep' && i.status === 'pending' && isRevisionName(i.topicOrSection)
}

/** Dates that hold a pending revision item. A revision day belongs to that one subject. */
export function revisionDates(snapshot: ScheduleSnapshot): Set<IsoDate> {
  return new Set(snapshot.items.filter(isRevisionItem).map((i) => i.scheduledDate))
}
