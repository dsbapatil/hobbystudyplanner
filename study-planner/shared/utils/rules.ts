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

/** 3 slots ≈ 2 hours of study per day. */
export const DAILY_SLOT_CAP = 3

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

export function maxSlotsFor(date: IsoDate, overrides: CalendarDayOverride[], defaultSlots?: DefaultSlots): number {
  const override = findOverride(date, overrides)
  if (override) return override.maxSlots
  const dayType = defaultDayType(date)
  const preferred = defaultSlots?.[dayType]
  return typeof preferred === 'number' ? preferred : DAILY_SLOT_CAP
}

/** A declared rest day (0 slots): no pressure, streak is protected. */
export function isRestDay(date: IsoDate, overrides: CalendarDayOverride[], defaultSlots?: DefaultSlots): boolean {
  return maxSlotsFor(date, overrides, defaultSlots) === 0
}

/** A declared light day (1 slot), e.g. busy after-school activity or low energy. */
export function isLightDay(date: IsoDate, overrides: CalendarDayOverride[], defaultSlots?: DefaultSlots): boolean {
  return maxSlotsFor(date, overrides, defaultSlots) === 1
}

/** homework and next_day_prep are allowed on school days and weekends (masked on vacation days); exam_prep can happen any day. */
export function isCategoryAllowed(category: ItemCategory, dayType: DayType): boolean {
  return dayType !== 'vacation' || category === 'exam_prep'
}

/** Parked (spillover) items do not use a slot. */
export function countsTowardCap(item: StudyItem): boolean {
  return item.status !== 'spillover'
}

export function itemsOn(date: IsoDate, items: StudyItem[]): StudyItem[] {
  return items.filter((i) => i.scheduledDate === date)
}

/** Items shown in the checklist for a date (category mask applied). */
export function visibleItemsOn(date: IsoDate, snapshot: ScheduleSnapshot): StudyItem[] {
  const dayType = effectiveDayType(date, snapshot.overrides)
  return itemsOn(date, snapshot.items).filter((i) => isCategoryAllowed(i.category, dayType))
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
    free: Math.max(0, maxSlots - used)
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

export type PlacementError = 'in_past' | 'homework_fixed' | 'category_not_allowed' | 'day_full' | 'after_exam_deadline' | 'exam_missing'

export interface PlacementCheck {
  ok: boolean
  error?: PlacementError
  /** Translation key `error.<code>` for the UI. */
  message?: UiText
}

export interface PlacementInput {
  category: ItemCategory
  examId: number | null
  /** When moving an existing item, its own slot must not count against the target day. */
  itemId?: number
}

/**
 * Can an item of this kind be placed (as pending) on `date`?
 * `extraLoad` lets callers reserve slots they have already handed out in the same proposal.
 */
export function checkPlacement(
  input: PlacementInput,
  date: IsoDate,
  snapshot: ScheduleSnapshot,
  extraLoad: Map<IsoDate, number> = new Map()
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

  // Homework and next-day prep are school-day obligations and are not capped at 3 per day.
  if (input.category === 'exam_prep') {
    const ownSlot = snapshot.items.some(
      (i) => i.id === input.itemId && i.scheduledDate === date && countsTowardCap(i)
    )
      ? 1
      : 0
    const cap = maxSlotsFor(date, snapshot.overrides, snapshot.defaultSlots)
    const used = dayLoad(date, snapshot.items) - ownSlot + (extraLoad.get(date) ?? 0)
    if (used >= cap) {
      return { ok: false, error: 'day_full', message: { key: 'error.day_full', params: { max: cap } } }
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
