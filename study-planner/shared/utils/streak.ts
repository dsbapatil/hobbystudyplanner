import type { CalendarDayOverride, DefaultSlots, IsoDate, StudyItem } from '../types/planner'
import { addDays } from './dates'
import { countsTowardCap, isDayComplete, isRequired, isRestDay, itemsOn } from './rules'

// Study streak (design-review C8), computed from items. Nothing is stored.
// - A day with required items counts when all of them are done (next-day prep is optional).
// - Days with nothing required neither break nor extend the streak.
// - Declared rest days (maxSlots === 0) neither break nor extend the streak.
// - Today only adds to the streak once complete; an unfinished today does not break it.

export function computeStreak(items: StudyItem[], today: IsoDate, overrides: CalendarDayOverride[] = [], defaultSlots?: DefaultSlots): number {
  const counted = items.filter((i) => countsTowardCap(i) && isRequired(i))
  if (counted.length === 0) return 0
  const earliest = counted.reduce((min, i) => (i.scheduledDate < min ? i.scheduledDate : min), today)

  let streak = !isRestDay(today, overrides, defaultSlots) && isDayComplete(today, counted) ? 1 : 0
  for (let d = addDays(today, -1); d >= earliest; d = addDays(d, -1)) {
    if (isRestDay(d, overrides, defaultSlots)) continue
    if (itemsOn(d, counted).length === 0) continue
    if (!isDayComplete(d, counted)) break
    streak++
  }
  return streak
}
