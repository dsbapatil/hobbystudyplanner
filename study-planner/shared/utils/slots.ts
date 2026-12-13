import type { IsoDate, ScheduleSnapshot } from '../types/planner'
import { addDays } from './dates'
import { checkPlacement, deadlineFor, maxSlotsFor, SEARCH_HORIZON_DAYS, type PlacementInput } from './rules'

// Free-slot finding. Shared by the reshuffle options, the exam-plan distributor and the agent tools.

export interface SlotSearch {
  /** First date to consider (inclusive). Defaults to today. */
  from?: IsoDate
  /** Last date to consider (inclusive). Defaults to the item's deadline, or the search horizon. */
  until?: IsoDate
  /** Slots already handed out by the proposal being built (date -> count). Updated by `reserve`. */
  reserved?: Map<IsoDate, number>
  /** Max slots this proposal may take on any single day (used by "spread it out"). */
  maxPerDay?: number
}

function lastSearchDate(input: PlacementInput, snapshot: ScheduleSnapshot, search: SlotSearch, from: IsoDate): IsoDate {
  const deadline = deadlineFor(input, snapshot)
  const horizon = addDays(from, SEARCH_HORIZON_DAYS)
  const candidates = [search.until, deadline ?? horizon].filter((d): d is IsoDate => !!d)
  return candidates.sort()[0]!
}

/** Earliest date where the item fits, or null if none before its deadline. */
export function findFirstFreeDate(
  input: PlacementInput,
  snapshot: ScheduleSnapshot,
  search: SlotSearch = {}
): IsoDate | null {
  const reserved = search.reserved ?? new Map<IsoDate, number>()
  const from = search.from && search.from > snapshot.today ? search.from : snapshot.today
  const until = lastSearchDate(input, snapshot, search, from)

  for (let d = from; d <= until; d = addDays(d, 1)) {
    if (search.maxPerDay != null && (reserved.get(d) ?? 0) >= search.maxPerDay) continue
    if (checkPlacement(input, d, snapshot, reserved).ok) return d
  }
  return null
}

export function reserve(reserved: Map<IsoDate, number>, date: IsoDate): void {
  reserved.set(date, (reserved.get(date) ?? 0) + 1)
}

export interface FreeDay {
  date: IsoDate
  free: number
}

/** Every date in the window where this kind of item fits, with how many slots are free. */
export function listFreeDays(
  input: PlacementInput,
  snapshot: ScheduleSnapshot,
  search: SlotSearch = {}
): FreeDay[] {
  const reserved = search.reserved ?? new Map<IsoDate, number>()
  const from = search.from && search.from > snapshot.today ? search.from : snapshot.today
  const until = lastSearchDate(input, snapshot, search, from)
  const out: FreeDay[] = []

  for (let d = from; d <= until; d = addDays(d, 1)) {
    if (!checkPlacement(input, d, snapshot, reserved).ok) continue
    // checkPlacement says at least one slot is free; count exactly how many.
    let free = 0
    const probe = new Map(reserved)
    const cap = maxSlotsFor(d, snapshot.overrides, snapshot.defaultSlots)
    while (free < cap && checkPlacement(input, d, snapshot, probe).ok) {
      free++
      reserve(probe, d)
    }
    out.push({ date: d, free })
  }
  return out
}
