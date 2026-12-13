import type { IsoDate, ScheduleSnapshot } from '../types/planner'
import { addDays } from './dates'
import { checkPlacement, deadlineFor, SEARCH_HORIZON_DAYS, type PlacementInput } from './rules'
import { DEFAULT_ITEM_MINUTES, dayBudgetMinutes, dayLoadMinutes, isRevisionItem } from './workload'

// Automatic date finding. There is no hard per-day item cap: days are ranked by load vs their minute budget.
// Shared by the reshuffle options, the exam-plan distributor and the agent tools.

export interface SlotSearch {
  /** First date to consider (inclusive). Defaults to today. */
  from?: IsoDate
  /** Last date to consider (inclusive). Defaults to the item's deadline, or the search horizon. */
  until?: IsoDate
  /** Sessions already handed out by the proposal being built (date -> count, ~40 min each). Updated by `reserve`. */
  reserved?: Map<IsoDate, number>
  /** Max sessions this proposal may take on any single day (used by "spread it out"). */
  maxPerDay?: number
}

function lastSearchDate(input: PlacementInput, snapshot: ScheduleSnapshot, search: SlotSearch, from: IsoDate): IsoDate {
  const deadline = deadlineFor(input, snapshot)
  const horizon = addDays(from, SEARCH_HORIZON_DAYS)
  const candidates = [search.until, deadline ?? horizon].filter((d): d is IsoDate => !!d)
  return candidates.sort()[0]!
}

export interface PlacementDay {
  date: IsoDate
  /** Pending minutes already on the day (plus what this proposal reserved), without the item being moved. */
  loadMinutes: number
  budgetMinutes: number
  /** Budget 0: a rest day. Soft: used only when nothing else is allowed. */
  rest: boolean
  /** The day holds a revision session: it belongs to that subject, so other exam prep avoids it. */
  revisionDay: boolean
}

/** Every date in the window where this kind of item is allowed by the hard rules, with its load. Never refuses for being busy. */
export function listPlacementDays(
  input: PlacementInput,
  snapshot: ScheduleSnapshot,
  search: SlotSearch = {}
): PlacementDay[] {
  const reserved = search.reserved ?? new Map<IsoDate, number>()
  const from = search.from && search.from > snapshot.today ? search.from : snapshot.today
  const until = lastSearchDate(input, snapshot, search, from)
  const own = input.itemId != null ? snapshot.items.find((i) => i.id === input.itemId) : undefined
  const revisionDays = new Set(snapshot.items.filter((i) => i.id !== input.itemId && isRevisionItem(i)).map((i) => i.scheduledDate))
  const out: PlacementDay[] = []

  for (let d = from; d <= until; d = addDays(d, 1)) {
    if (search.maxPerDay != null && (reserved.get(d) ?? 0) >= search.maxPerDay) continue
    if (!checkPlacement(input, d, snapshot).ok) continue
    const ownMinutes = own && own.status === 'pending' && own.scheduledDate === d ? (own.estMinutes ?? DEFAULT_ITEM_MINUTES) : 0
    const budgetMinutes = dayBudgetMinutes(d, snapshot)
    out.push({
      date: d,
      loadMinutes: dayLoadMinutes(d, snapshot) - ownMinutes + (reserved.get(d) ?? 0) * DEFAULT_ITEM_MINUTES,
      budgetMinutes,
      rest: budgetMinutes === 0,
      revisionDay: input.category === 'exam_prep' && revisionDays.has(d)
    })
  }
  return out
}

/**
 * Best date for an item: the earliest day under budget; if every allowed day would go over, the least overloaded one.
 * Rest days and revision days are the last resort. Null only when no date is allowed at all.
 */
export function findFirstFreeDate(
  input: PlacementInput,
  snapshot: ScheduleSnapshot,
  search: SlotSearch = {}
): IsoDate | null {
  const est = (input.itemId != null ? snapshot.items.find((i) => i.id === input.itemId)?.estMinutes : undefined) ?? DEFAULT_ITEM_MINUTES
  let best: { date: IsoDate; key: [number, number, number, number] } | null = null
  for (const d of listPlacementDays(input, snapshot, search)) {
    const over = Math.max(0, d.loadMinutes + est - d.budgetMinutes)
    const key: [number, number, number, number] = [d.rest ? 1 : 0, d.revisionDay ? 1 : 0, over > 0 ? 1 : 0, over]
    if (!best || compareKey(key, best.key) < 0) best = { date: d.date, key }
  }
  return best?.date ?? null
}

function compareKey(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!
  return 0
}

export function reserve(reserved: Map<IsoDate, number>, date: IsoDate): void {
  reserved.set(date, (reserved.get(date) ?? 0) + 1)
}
