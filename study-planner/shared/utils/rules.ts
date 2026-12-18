import type {
  CalendarDayOverride,
  DayInfo,
  DayType,
  Exam,
  IsoDate,
  ScheduleSnapshot,
  StudyItem,
  StudySession,
  TaskKind,
  UiText
} from '../types/planner'
import { addDays, weekday } from './dates'
import { dayBudgetMinutes, dayFreeMinutes, dayLoadMinutes, isRevisionDay, MAX_ITEM_MINUTES } from './workload'

// Deterministic scheduling rules (03-scheduling-engine.md). Pure functions only: no DB, no network, no clock.

/** How far ahead we look for free days when a task has no deadline. */
export const SEARCH_HORIZON_DAYS = 60

/** Public holidays (MM-DD) that are rest days unless the student changes that date. */
const PUBLIC_HOLIDAYS = new Set(['12-25', '12-26', '01-01'])

export function isPublicHoliday(date: IsoDate): boolean {
  return PUBLIC_HOLIDAYS.has(date.slice(5))
}

export function defaultDayType(date: IsoDate): DayType {
  if (isPublicHoliday(date)) return 'rest'
  const d = weekday(date)
  return d === 0 || d === 6 ? 'weekend' : 'school'
}

export function findOverride(date: IsoDate, overrides: CalendarDayOverride[]): CalendarDayOverride | undefined {
  return overrides.find((o) => o.date === date)
}

export function effectiveDayType(date: IsoDate, overrides: CalendarDayOverride[]): DayType {
  return findOverride(date, overrides)?.dayType ?? defaultDayType(date)
}

export function effectiveSession(date: IsoDate, overrides: CalendarDayOverride[]): StudySession {
  return findOverride(date, overrides)?.session ?? 'normal'
}

/** A rest day: no studying (capacity 0). */
export function isRestDay(date: IsoDate, overrides: CalendarDayOverride[]): boolean {
  return effectiveDayType(date, overrides) === 'rest'
}

/** A day the student does not study at all (alias for isRestDay). */
export function isNoStudyDay(date: IsoDate, snapshot: ScheduleSnapshot): boolean {
  return isRestDay(date, snapshot.overrides)
}

/**
 * Is `date` better left alone by prep for exam `examId`, because it is another subject's exam day or the day
 * before another subject's exam (their revision day)?
 */
export function isReservedForOtherExam(date: IsoDate, examId: number | null, snapshot: ScheduleSnapshot): boolean {
  const own = examById(examId, snapshot.exams)
  if (own && date === addDays(own.examDate, -1)) return false
  return snapshot.exams.some((e) => {
    if (e.id === examId || e.examDate < snapshot.today) return false
    if (own && e.subject.toLowerCase() === own.subject.toLowerCase()) return false
    if (e.examDate === date) return true
    return addDays(e.examDate, -1) === date
  })
}

/** Parked (spillover) items do not count toward day load or day completion. */
export function countsTowardCap(item: StudyItem): boolean {
  return item.status !== 'spillover'
}

export function itemsOn(date: IsoDate, items: StudyItem[]): StudyItem[] {
  return items.filter((i) => i.scheduledDate === date)
}

/** Items shown in the checklist for a date. */
export function visibleItemsOn(date: IsoDate, snapshot: ScheduleSnapshot): StudyItem[] {
  return itemsOn(date, snapshot.items)
}

export function dayInfo(date: IsoDate, snapshot: ScheduleSnapshot): DayInfo {
  const override = findOverride(date, snapshot.overrides)
  const dayType = effectiveDayType(date, snapshot.overrides)
  const session = effectiveSession(date, snapshot.overrides)
  const capacityMinutes = dayBudgetMinutes(date, snapshot)
  const loadMinutes = dayLoadMinutes(date, snapshot)
  const freeMinutes = dayFreeMinutes(date, snapshot)
  return {
    date,
    dayType,
    session,
    capacityMinutes,
    loadMinutes,
    freeMinutes,
    isRevisionDay: isRevisionDay(date, snapshot),
    ...(override?.remark ? { remark: override.remark } : {})
  }
}

export function examById(id: number | null, exams: Exam[]): Exam | undefined {
  return id == null ? undefined : exams.find((e) => e.id === id)
}

/** English and Dutch names of the same language, so "Dutch" matches an exam called "Nederlands" and vice versa. */
const LANGUAGE_GROUPS = [
  ['dutch', 'nederlands'], ['english', 'engels'], ['french', 'frans'], ['spanish', 'spaans'],
  ['german', 'duits'], ['italian', 'italiaans'], ['latin', 'latijn'], ['greek', 'grieks'],
  ['chinese', 'chinees'], ['turkish', 'turks'], ['arabic', 'arabisch'], ['russian', 'russisch']
]

/** Lower-case names a language answers to (itself plus its other-language name). */
function languageNames(name: string): Set<string> {
  const key = name.trim().toLowerCase()
  return new Set(LANGUAGE_GROUPS.find((g) => g.includes(key)) ?? [key])
}

/** Latest exam date matching a vocab language (case-insensitive, English or Dutch name), or null if no exam for that language. */
export function vocabDeadline(language: string | null | undefined, exams: Exam[]): IsoDate | null {
  if (!language?.trim()) return null
  const names = languageNames(language)
  let latest: IsoDate | null = null
  for (const e of exams) {
    if (names.has(e.subject.trim().toLowerCase())) {
      if (!latest || e.examDate > latest) latest = e.examDate
    }
  }
  return latest
}

/** A pending item whose date has passed. */
export function isOverdue(item: StudyItem, today: IsoDate): boolean {
  return item.status === 'pending' && item.scheduledDate < today
}

export function overdueItems(snapshot: ScheduleSnapshot): StudyItem[] {
  return snapshot.items.filter((i) => isOverdue(i, snapshot.today))
}

/** All four task kinds count toward day completion (next_day_prep is removed). */
export function isRequired(_item: StudyItem): boolean {
  return true
}

/** Required, non-parked items on a date: the ones that decide "day complete". */
export function requiredItemsOn(date: IsoDate, items: StudyItem[]): StudyItem[] {
  return itemsOn(date, items).filter((i) => countsTowardCap(i) && isRequired(i))
}

/**
 * A day is complete when it has at least one required item and all of them are done.
 * Parked items are ignored. Days with nothing required are never "complete".
 */
export function isDayComplete(date: IsoDate, items: StudyItem[]): boolean {
  const required = requiredItemsOn(date, items)
  return required.length > 0 && required.every((i) => i.status === 'done')
}

export function nextSchoolDay(after: IsoDate, overrides: CalendarDayOverride[]): IsoDate {
  let d = addDays(after, 1)
  for (let i = 0; i < SEARCH_HORIZON_DAYS; i++, d = addDays(d, 1)) {
    if (effectiveDayType(d, overrides) === 'school') return d
  }
  return addDays(after, 1)
}

/** Most recent school day on or before `date` (within 14 days), falling back to `date`. */
export function homeworkOriginDate(date: IsoDate, overrides: CalendarDayOverride[]): IsoDate {
  let d = date
  for (let i = 0; i < 14; i++, d = addDays(d, -1)) {
    if (effectiveDayType(d, overrides) === 'school') return d
  }
  return date
}

/**
 * Valid date window [from, until] (inclusive) for a homework task currently on `date`.
 * From its school day's evening up to the day before the next school day.
 * E.g. Friday's homework -> [Fri, Sun]; Monday's homework -> [Mon, Mon].
 */
export function homeworkWindow(date: IsoDate, overrides: CalendarDayOverride[]): { from: IsoDate; until: IsoDate } {
  const from = homeworkOriginDate(date, overrides)
  const until = addDays(nextSchoolDay(from, overrides), -1)
  return { from, until: until < from ? from : until }
}

// ---------- Placement validation (Hard rules only) ----------

export type PlacementError =
  | 'in_past'
  | 'homework_window'
  | 'after_exam_deadline'
  | 'revision_day_only'
  | 'exam_missing'
  | 'task_too_long'

export interface PlacementCheck {
  ok: boolean
  error?: PlacementError
  /** Translation key `error.<code>` for the UI. */
  message?: UiText
}

export interface PlacementInput {
  kind: TaskKind
  examId: number | null
  /** The item being moved, if any (used to compute the homework window). */
  itemId?: number
  /** For `vocab` tasks: language name. */
  language?: string | null
  /** For a new item: what the student's own rules match on. */
  subject?: string
  topic?: string
  minutes?: number
}

/**
 * Hard placement rules (03-scheduling-engine.md section 3). Never broken by any operation (manual, engine, or agent):
 * 1. Nothing in the past.
 * 2. exam_prep and revision strictly before the exam; revision exactly on the day before it.
 * 3. Homework only inside its window (its school day up to the day before the next school day).
 * 4. Vocab for a language only up to and including that language's exam date.
 * 5. One task at most 240 minutes.
 *
 * Rest days, session budgets and student rules are soft rules enforced by the engine only.
 */
export function checkPlacement(
  input: PlacementInput,
  date: IsoDate,
  snapshot: ScheduleSnapshot
): PlacementCheck {
  if (date < snapshot.today) {
    return { ok: false, error: 'in_past', message: { key: 'error.in_past' } }
  }

  if (input.minutes != null && input.minutes > MAX_ITEM_MINUTES) {
    return { ok: false, error: 'task_too_long', message: { key: 'error.task_too_long' } }
  }

  if (input.kind === 'homework' && input.itemId != null) {
    const current = snapshot.items.find((i) => i.id === input.itemId)
    if (current && current.scheduledDate !== date) {
      const win = homeworkWindow(current.scheduledDate, snapshot.overrides)
      if (date < win.from || date > win.until) {
        return { ok: false, error: 'homework_window', message: { key: 'error.homework_window' } }
      }
    }
  }

  if (input.kind === 'vocab') {
    const current = input.itemId != null ? snapshot.items.find((i) => i.id === input.itemId) : undefined
    const lang = input.language ?? current?.language ?? input.subject ?? current?.subject
    const deadline = vocabDeadline(lang, snapshot.exams)
    if (deadline && date > deadline) {
      return {
        ok: false,
        error: 'after_exam_deadline',
        message: { key: 'error.after_exam_deadline', params: { subject: lang ?? '' } }
      }
    }
  }

  if (input.kind === 'exam_prep' || input.kind === 'revision') {
    const exam = examById(input.examId, snapshot.exams)
    if (!exam) return { ok: false, error: 'exam_missing', message: { key: 'error.exam_missing' } }
    if (date >= exam.examDate) {
      return {
        ok: false,
        error: 'after_exam_deadline',
        message: { key: 'error.after_exam_deadline', params: { subject: exam.subject } }
      }
    }
    if (input.kind === 'revision' && date !== addDays(exam.examDate, -1)) {
      return {
        ok: false,
        error: 'revision_day_only',
        message: { key: 'error.revision_day_only', params: { subject: exam.subject } }
      }
    }
  }

  return { ok: true }
}

/** Latest allowed date (inclusive) for a task, or null when it has no deadline. */
export function deadlineFor(item: PlacementInput, snapshot: ScheduleSnapshot): IsoDate | null {
  if (item.kind === 'exam_prep' || item.kind === 'revision') {
    const exam = examById(item.examId, snapshot.exams)
    return exam ? addDays(exam.examDate, -1) : null
  }
  if (item.kind === 'homework' && item.itemId != null) {
    const current = snapshot.items.find((i) => i.id === item.itemId)
    return current ? homeworkWindow(current.scheduledDate, snapshot.overrides).until : null
  }
  if (item.kind === 'vocab') {
    const current = item.itemId != null ? snapshot.items.find((i) => i.id === item.itemId) : undefined
    return vocabDeadline(item.language ?? current?.language ?? item.subject ?? current?.subject, snapshot.exams)
  }
  return null
}
