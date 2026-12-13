import type { IsoDate, ScheduleSnapshot } from '../types/planner'
import { maxSlotsFor } from './rules'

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

/** Minutes a day can hold: its slot cap times 40 min (120 on a default day, 0 on a rest day). */
export function dayBudgetMinutes(date: IsoDate, snapshot: ScheduleSnapshot): number {
  return maxSlotsFor(date, snapshot.overrides, snapshot.defaultSlots) * DEFAULT_ITEM_MINUTES
}
