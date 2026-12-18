import type { IsoDate, ItemCategory, ScheduleSnapshot } from '../types/planner'
import { taskType, type TaskType } from './workload'

/**
 * The one place that decides how good a day is for a task. Slot finding, exam plans (including dates proposed by
 * Gemini), knock-on moves and replans all judge days with these functions; none of them has day preferences of its own.
 *
 * `dayKey` ranks single placements (lower is better, compared left to right). `itemPenalty` and `dayPenalty` are the
 * same judgements as numbers, for the replan search, which compares whole schedules.
 */

export interface DayTask {
  id?: number
  subject: string
  topic: string
  category: ItemCategory
}

/** A pending task that is (or would be) on the day. */
export interface Occupant {
  id: number
  subject: string
  category: ItemCategory
  type: TaskType
}

/** What the other tasks on a day mean for one task. */
export interface Company {
  /** Test prep of another subject is on the day. Homework and vocab practice are no subject for this. */
  mixed: boolean
  /** Test prep of the same subject is on the day. */
  own: boolean
  /** The day already has a full session (2 topics) of the same subject, so another topic belongs on another day. */
  crowded: boolean
  /** How many vocab practices of the same subject are on the day, when the task is vocab practice itself. */
  vocabClash: number
  /** A revision session is on the day: that day belongs to its subject. */
  revisionDay: 'own' | 'other' | null
}

export interface DayFactors extends Company {
  /** The student does not study that day. */
  rest: boolean
  /** Another subject's exam day, or the day before it. */
  otherExam: boolean
  /** The student's own rules: 1 = an `avoid` rule matches, -1 = a `prefer` rule matches, 0 = neither. */
  ruleRank: number
  /** Minutes over the day's budget with the task on it. */
  over: number
}

/** Topics of one subject that make up one day's session. More go to another day when there is one. */
export const TOPICS_PER_SESSION = 2

const norm = (subject: string) => subject.trim().toLowerCase()

export function occupant(i: { id: number; subject: string; category: ItemCategory; topicOrSection: string }): Occupant {
  return { id: i.id, subject: norm(i.subject), category: i.category, type: taskType(i.topicOrSection) }
}

export function occupantsOn(date: IsoDate, snapshot: ScheduleSnapshot): Occupant[] {
  return snapshot.items.filter((i) => i.scheduledDate === date && i.status === 'pending').map(occupant)
}

export function companyFor(task: DayTask, occupants: readonly Occupant[]): Company {
  const subject = norm(task.subject)
  const type = taskType(task.topic)
  const out: Company = { mixed: false, own: false, crowded: false, vocabClash: 0, revisionDay: null }
  let ownTopics = 0
  for (const o of occupants) {
    if (task.id != null && o.id === task.id) continue
    if (type === 'vocab' && o.type === 'vocab' && o.subject === subject) out.vocabClash++
    if (task.category !== 'exam_prep' || o.category !== 'exam_prep' || o.type === 'vocab') continue
    if (o.type === 'revision' && type !== 'vocab' && out.revisionDay !== 'other') out.revisionDay = o.subject === subject ? 'own' : 'other'
    if (type === 'vocab') continue
    if (o.subject === subject) {
      out.own = true
      if (o.type === 'topic') ownTopics++
    } else out.mixed = true
  }
  out.crowded = type === 'topic' && ownTopics >= TOPICS_PER_SESSION
  return out
}

/**
 * Rank of a day for one task. In order: not a rest day, not a revision day, within the day's budget, the student's
 * own rules, then subjects and other tests (with "one subject per day" a day without other subjects comes before
 * everything that follows), least overload, how much of the subject is there already, and vocab spread.
 * `newSession` ranks the day for the first topic of a new session, which prefers a day without its subject.
 */
export function dayKey(f: DayFactors, oneSubject: boolean, newSession = false): number[] {
  const own = f.crowded ? 2 : f.own !== newSession ? 0 : 1
  const first = [f.rest ? 1 : 0, f.revisionDay ? 1 : 0, f.over > 0 ? 1 : 0]
  const mixed = f.mixed ? 1 : 0
  const otherExam = f.otherExam ? 1 : 0
  return oneSubject
    ? [...first, f.ruleRank, mixed, otherExam, f.over, own, f.vocabClash]
    : [...first, otherExam, f.ruleRank, f.over, f.crowded ? 1 : 0, mixed, f.vocabClash]
}

export function compareKeys(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!
  return 0
}

// ---------- The same judgements as costs ----------

const OTHERS_DAY = 300
const AVOID_DAY = 150
const PREFER_DAY = -60
const VOCAB_CLASH = 150
const CROWDED_DAY = 40
/** Moving a task onto another subject's day. Stays below the cost of overloading a day by a whole topic. */
const MOVED_TO_MIXED = { oneSubject: 70, free: 20 }
const ONE_SUBJECT_MIXING = 8

/**
 * Cost of having a task on a day. Sharing with other subjects or with the same language's vocab only costs for a
 * task that is being moved there: nothing is moved just to tidy up how the days already are.
 */
export function itemPenalty(f: Omit<DayFactors, 'over' | 'rest'>, moved: boolean, oneSubject: boolean): number {
  let total = f.otherExam || f.revisionDay === 'other' ? OTHERS_DAY : 0
  total += f.ruleRank > 0 ? AVOID_DAY : f.ruleRank < 0 ? PREFER_DAY : 0
  if (moved) {
    if (f.mixed) total += oneSubject ? MOVED_TO_MIXED.oneSubject : MOVED_TO_MIXED.free
    if (f.crowded) total += CROWDED_DAY
    total += f.vocabClash * VOCAB_CLASH
  }
  return total
}

/** Cost of a day as a whole: minutes against its budget, and how many subjects share it. */
export function dayPenalty(
  day: { minutes: number; fixedMinutes: number; budget: number; subjects: number },
  w: { overload: number; uneven: number; mixing: number },
  oneSubject: boolean
): number {
  let total = Math.max(0, day.subjects - 1) * w.mixing * (oneSubject ? ONE_SUBJECT_MIXING : 1)
  if (day.budget === 0) total += (day.minutes - day.fixedMinutes) * w.overload
  else total += Math.max(0, day.minutes - day.budget) * w.overload + ((day.minutes * day.minutes) / 600) * w.uneven
  return total
}
