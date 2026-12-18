import { WEEKDAY_KEYS } from '../types/planner'
import type {
  CalendarDayOverride,
  DayInfo,
  DayType,
  DefaultSlots,
  Exam,
  IsoDate,
  ItemCategory,
  ScheduleSnapshot,
  StudyItem,
  UiText
} from '../types/planner'
import { addDays, weekday } from './dates'

// Deterministic scheduling rules. Pure functions only: no DB, no network, no clock.

/** 3 slots ≈ 2 hours of study on a school day. */
export const DAILY_SLOT_CAP = 3

/** Usual sessions per day type when the student set nothing themselves. */
export function defaultSlotsFor(dayType: DayType): number {
  return dayType === 'school' ? DAILY_SLOT_CAP : 4
}

/** How far ahead we look for free slots when an item has no deadline. */
export const SEARCH_HORIZON_DAYS = 60

export function defaultDayType(date: IsoDate): DayType {
  const d = weekday(date)
  return d === 0 || d === 6 ? 'weekend' : 'school'
}

export function findOverride(date: IsoDate, overrides: CalendarDayOverride[]): CalendarDayOverride | undefined {
  return overrides.find((o) => o.date === date)
}

export function effectiveDayType(date: IsoDate, overrides: CalendarDayOverride[]): DayType {
  return findOverride(date, overrides)?.dayType ?? defaultDayType(date)
}

/** Public holidays (MM-DD) that are rest days unless the student says otherwise for that date. */
const PUBLIC_HOLIDAYS = new Set(['12-25', '12-26', '01-01'])

export function isPublicHoliday(date: IsoDate): boolean {
  return PUBLIC_HOLIDAYS.has(date.slice(5))
}

export function maxSlotsFor(date: IsoDate, overrides: CalendarDayOverride[], defaultSlots?: DefaultSlots): number {
  const override = findOverride(date, overrides)
  if (override) return override.maxSlots
  if (isPublicHoliday(date)) return 0
  const dayType = defaultDayType(date)
  return defaultSlots?.[WEEKDAY_KEYS[weekday(date)]!] ?? defaultSlots?.[dayType] ?? defaultSlotsFor(dayType)
}

/** A day the student does not study at all. The only kind of day that is off limits: busy days are just lighter. */
export function isNoStudyDay(date: IsoDate, snapshot: ScheduleSnapshot): boolean {
  return maxSlotsFor(date, snapshot.overrides, snapshot.defaultSlots) === 0
}

/**
 * Is `date` better left alone by prep for exam `examId`, because it is another subject's exam day or the day
 * before another subject's exam (their revision day)? A preference: exam weeks sometimes leave no choice.
 */
export function isReservedForOtherExam(date: IsoDate, examId: number | null, snapshot: ScheduleSnapshot): boolean {
  const own = examById(examId, snapshot.exams)
  if (own && date === addDays(own.examDate, -1)) return false
  return snapshot.exams.some((e) => {
    if (e.id === examId || e.examDate < snapshot.today) return false
    if (own && e.subject.toLowerCase() === own.subject.toLowerCase()) return false
    if (e.examDate === date) return true
    let eve = addDays(e.examDate, -1)
    while (eve > snapshot.today && isNoStudyDay(eve, snapshot)) eve = addDays(eve, -1)
    return eve === date
  })
}

/** A declared rest day (0 slots): no pressure, streak is protected. */
export function isRestDay(date: IsoDate, overrides: CalendarDayOverride[], defaultSlots?: DefaultSlots): boolean {
  return maxSlotsFor(date, overrides, defaultSlots) === 0
}

/** A declared light day (1 slot), e.g. busy after-school activity or low energy. */
export function isLightDay(date: IsoDate, overrides: CalendarDayOverride[], defaultSlots?: DefaultSlots): boolean {
  return maxSlotsFor(date, overrides, defaultSlots) === 1
}

/** next_day_prep is masked on vacation days; homework and exam_prep can happen on any day type. */
export function isCategoryAllowed(category: ItemCategory, dayType: DayType): boolean {
  return dayType !== 'vacation' || category !== 'next_day_prep'
}

/** Parked (spillover) items do not use a slot. */
export function countsTowardCap(item: StudyItem): boolean {
  return item.status !== 'spillover'
}

export function itemsOn(date: IsoDate, items: StudyItem[]): StudyItem[] {
  return items.filter((i) => i.scheduledDate === date)
}

/** Items shown in the checklist for a date (category mask applied; a pinned item is always shown). */
export function visibleItemsOn(date: IsoDate, snapshot: ScheduleSnapshot): StudyItem[] {
  const dayType = effectiveDayType(date, snapshot.overrides)
  return itemsOn(date, snapshot.items).filter((i) => i.pinned || isCategoryAllowed(i.category, dayType))
}

export function dayLoad(date: IsoDate, items: StudyItem[]): number {
  return itemsOn(date, items).filter(countsTowardCap).length
}

export function dayInfo(date: IsoDate, snapshot: ScheduleSnapshot): DayInfo {
  const maxSlots = maxSlotsFor(date, snapshot.overrides, snapshot.defaultSlots)
  const used = dayLoad(date, snapshot.items)
  return {
    date,
    dayType: effectiveDayType(date, snapshot.overrides),
    maxSlots,
    used,
  }
}

export function examById(id: number | null, exams: Exam[]): Exam | undefined {
  return id == null ? undefined : exams.find((e) => e.id === id)
}

/** A pending item whose date has passed. */
export function isOverdue(item: StudyItem, today: IsoDate): boolean {
  return item.status === 'pending' && item.scheduledDate < today
}

export function overdueItems(snapshot: ScheduleSnapshot): StudyItem[] {
  return snapshot.items.filter((i) => isOverdue(i, snapshot.today))
}

/** next_day_prep is optional: it uses a slot but is never needed to finish the day. */
export function isRequired(item: StudyItem): boolean {
  return item.category !== 'next_day_prep'
}

/** Required, non-parked items on a date: the ones that decide "day complete". */
export function requiredItemsOn(date: IsoDate, items: StudyItem[]): StudyItem[] {
  return itemsOn(date, items).filter((i) => countsTowardCap(i) && isRequired(i))
}

/**
 * A day is complete when it has at least one required item and all of them are done.
 * Parked and optional (next-day prep) items are ignored. Days with nothing required are never "complete".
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

// ---------- Placement validation ----------

export type PlacementError = 'in_past' | 'no_study_day' | 'homework_fixed' | 'category_not_allowed' | 'after_exam_deadline' | 'exam_missing'

export interface PlacementCheck {
  ok: boolean
  error?: PlacementError
  /** Translation key `error.<code>` for the UI. */
  message?: UiText
}

export interface PlacementInput {
  category: ItemCategory
  examId: number | null
  /** The item being moved, if any (homework stays on its own day). */
  itemId?: number
  /** For a new item: what the student's own rules match on. An existing item's values are looked up by `itemId`. */
  subject?: string
  topic?: string
  minutes?: number
}

/**
 * Can an item of this kind be placed (as pending) on `date`? Hard rules only: no past dates, exam prep strictly
 * before the exam, no next-day prep on vacation days, homework stays on its day. How busy a day is is a soft
 * judgement (see workload.ts / day-impact.ts), never a rejection.
 */
export function checkPlacement(
  input: PlacementInput,
  date: IsoDate,
  snapshot: ScheduleSnapshot
): PlacementCheck {
  if (date < snapshot.today) {
    return { ok: false, error: 'in_past', message: { key: 'error.in_past' } }
  }

  // Homework belongs to the day it was given for and is never moved.
  if (input.category === 'homework' && input.itemId != null) {
    const current = snapshot.items.find((i) => i.id === input.itemId)
    if (current && current.scheduledDate !== date) {
      return { ok: false, error: 'homework_fixed', message: { key: 'error.homework_fixed' } }
    }
  }

  const dayType = effectiveDayType(date, snapshot.overrides)
  if (!isCategoryAllowed(input.category, dayType)) {
    return {
      ok: false,
      error: 'category_not_allowed',
      message: { key: 'error.category_not_allowed' }
    }
  }

  if (input.category !== 'homework' && isNoStudyDay(date, snapshot)) {
    return { ok: false, error: 'no_study_day', message: { key: 'error.no_study_day' } }
  }

  if (input.category === 'exam_prep') {
    const exam = examById(input.examId, snapshot.exams)
    if (!exam) return { ok: false, error: 'exam_missing', message: { key: 'error.exam_missing' } }
    // Exam prep must be finished strictly before the exam day.
    if (date >= exam.examDate) {
      return {
        ok: false,
        error: 'after_exam_deadline',
        message: { key: 'error.after_exam_deadline', params: { subject: exam.subject } }
      }
    }
  }

  return { ok: true }
}

/** Latest allowed date (inclusive) for an item, or null when it has no deadline. */
export function deadlineFor(item: PlacementInput, snapshot: ScheduleSnapshot): IsoDate | null {
  if (item.category !== 'exam_prep') return null
  const exam = examById(item.examId, snapshot.exams)
  return exam ? addDays(exam.examDate, -1) : null
}
