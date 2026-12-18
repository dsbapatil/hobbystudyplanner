import type { IsoDate, ScheduleSnapshot } from '../types/planner'
import { addDays } from './dates'
import { countsTowardCap, isNoStudyDay, itemsOn, maxSlotsFor } from './rules'
import { DEFAULT_ITEM_MINUTES, dayBudgetMinutes, dayLoadMinutes, isRevisionItem, revisionDates } from './workload'

// "What does this proposal do to those days?" Workload is a soft judgement in minutes (no per-day item cap).
// Pure, shared by the agent tools, the UI note and tests.

/** A day is 'busy' from this share of its minute budget. */
export const BUSY_RATIO = 0.85

/**
 * ok: fits. busy: at least 85% of the budget. over: more minutes than the budget.
 * rest: a rest day (budget 0) that gets work. revision_day: a day with a revision session that also holds other exam prep.
 */
export type DayStatus = 'ok' | 'busy' | 'over' | 'rest' | 'revision_day'

export interface MovableItem {
  id: number
  subject: string
  topic: string
  estMinutes: number
}

export interface DayImpact {
  date: IsoDate
  itemsBefore: number
  itemsAfter: number
  /** Planned sessions the day is meant for (the minute budget is this times 40). */
  slotsMax: number
  minutesBefore: number
  minutesAfter: number
  budgetMinutes: number
  status: DayStatus
  /** Pending exam_prep items on this day (after the change) that could move to a lighter day. Never homework, never the revision itself. */
  movableItems: MovableItem[]
}

/** Statuses that need the model to make room (or ask the student). */
export const CROWDED: DayStatus[] = ['over', 'rest', 'revision_day']

export function dayImpact(dates: IsoDate[], before: ScheduleSnapshot, after: ScheduleSnapshot): DayImpact[] {
  return [...new Set(dates)].sort().map((date) => {
    const slotsMax = maxSlotsFor(date, after.overrides, after.defaultSlots)
    const onDay = itemsOn(date, after.items)
    const itemsAfter = onDay.filter(countsTowardCap).length
    const minutesAfter = dayLoadMinutes(date, after)
    const budgetMinutes = dayBudgetMinutes(date, after)
    const pendingPrep = onDay.filter((i) => i.category === 'exam_prep' && i.status === 'pending')
    const hasRevision = onDay.some(isRevisionItem)
    const otherPrep = pendingPrep.filter((i) => !isRevisionItem(i))
    let status: DayStatus = 'ok'
    if (isNoStudyDay(date, after) && itemsAfter > 0) status = 'rest'
    else if (hasRevision && otherPrep.length > 0) status = 'revision_day'
    else if (minutesAfter > budgetMinutes) status = 'over'
    else if (budgetMinutes > 0 && minutesAfter >= budgetMinutes * BUSY_RATIO) status = 'busy'
    return {
      date,
      itemsBefore: itemsOn(date, before.items).filter(countsTowardCap).length,
      itemsAfter,
      slotsMax,
      minutesBefore: dayLoadMinutes(date, before),
      minutesAfter,
      budgetMinutes,
      status,
      // id <= 0: created by this very proposal, not worth moving.
      movableItems: otherPrep
        .filter((i) => i.id > 0)
        .map((i) => ({ id: i.id, subject: i.subject, topic: i.topicOrSection, estMinutes: i.estMinutes ?? DEFAULT_ITEM_MINUTES }))
    }
  })
}

/** Dates (today or later) whose items or planned load differ between the two snapshots. */
export function touchedDates(before: ScheduleSnapshot, after: ScheduleSnapshot): IsoDate[] {
  const out = new Set<IsoDate>()
  const key = (i: { scheduledDate: IsoDate; status: string; estMinutes?: number }) => `${i.scheduledDate}|${i.status}|${i.estMinutes ?? DEFAULT_ITEM_MINUTES}`
  const prev = new Map(before.items.map((i) => [i.id, i]))
  const seen = new Set<number>()
  for (const i of after.items) {
    seen.add(i.id)
    const p = prev.get(i.id)
    if (!p) out.add(i.scheduledDate)
    else if (key(p) !== key(i)) {
      out.add(p.scheduledDate)
      out.add(i.scheduledDate)
    }
  }
  for (const p of before.items) if (!seen.has(p.id)) out.add(p.scheduledDate)
  for (const o of [...before.overrides, ...after.overrides]) {
    if (maxSlotsFor(o.date, before.overrides, before.defaultSlots) !== maxSlotsFor(o.date, after.overrides, after.defaultSlots)) out.add(o.date)
  }
  return [...out].filter((d) => d >= after.today).sort()
}

/** Days (today..before `limit`, exclusive) that can take one more default-size session without getting busy and are not rest or revision days. */
export function lighterDays(after: ScheduleSnapshot, limit: IsoDate, max = 5): IsoDate[] {
  const out: IsoDate[] = []
  const revision = revisionDates(after)
  for (let d = after.today; d < limit && out.length < max; d = addDays(d, 1)) {
    const budget = dayBudgetMinutes(d, after)
    if (isNoStudyDay(d, after) || revision.has(d)) continue
    if (dayLoadMinutes(d, after) + DEFAULT_ITEM_MINUTES > budget * BUSY_RATIO) continue
    out.push(d)
  }
  return out
}

/** Short instruction for the model when a touched day is over, a rest day or a revision day; null when everything fits. */
export function impactAdvice(impacts: DayImpact[]): string | null {
  const crowded = impacts.filter((d) => CROWDED.includes(d.status))
  if (crowded.length === 0) return null
  const list = crowded.map((d) => `${d.date} (${d.status})`).join(', ')
  const movable = crowded.some((d) => d.movableItems.length > 0)
  const why = 'over = more than the day can hold, rest = a rest day, revision_day = a revision day is for that one subject so other exam prep must not be there'
  if (movable) {
    return `Too heavy: ${list}. (${why}.) Make room in the SAME proposal: add update_item changes (new date) that move pending exam_prep items from that day (see movable_items) to lighter days before their exam (see lighter_days, or get_schedule for days under their budget). Never move homework. If no lighter day exists before the exam, do not propose: ask the student one short question with two simple choices.`
  }
  return `Too heavy: ${list}. (${why}.) Nothing can be moved off it (only homework or fixed items). Do not propose this as is: ask the student one short question with two simple choices (for example a different day, or keep it).`
}
