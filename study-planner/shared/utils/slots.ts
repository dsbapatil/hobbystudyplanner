import type { IsoDate, ScheduleSnapshot } from '../types/planner'
import { buildContext, matchRules, type RuleTask } from './agenda-rules'
import { addDays } from './dates'
import { companyFor, compareKeys, dayKey, occupantsOn, type DayFactors } from './day-score'
import { checkPlacement, deadlineFor, examById, isNoStudyDay, isReservedForOtherExam, SEARCH_HORIZON_DAYS, type PlacementInput } from './rules'
import { DEFAULT_ITEM_MINUTES, dayBudgetMinutes, dayLoadMinutes, oneSubjectPerDay } from './workload'

// Automatic date finding. There is no hard per-day item cap: allowed days are ranked by `dayKey` (day-score.ts).
// Shared by the reshuffle options, the exam-plan distributor, knock-on moves and the agent tools.

export interface SlotSearch {
  /** First date to consider (inclusive). Defaults to today. */
  from?: IsoDate
  /** Last date to consider (inclusive). Defaults to the item's deadline, or the search horizon. */
  until?: IsoDate
  /** Sessions already handed out by the proposal being built (date -> count, ~40 min each). Updated by `reserve`. */
  reserved?: Map<IsoDate, number>
  /** Max sessions this proposal may take on any single day (used by "spread it out"). */
  maxPerDay?: number
  /**
   * Items the proposal being built has already given a date (id -> date). They count as being on that day, with their
   * subject and minutes. `reserved` then only counts sessions for `maxPerDay`.
   */
  placed?: Map<number, IsoDate>
  /** A day kept free for the plan's own revision session: judged like a revision day. */
  reserveDate?: IsoDate | null
  /** Ranking for the first topic of a new session of its subject (see `dayKey`). */
  newSession?: boolean
}

function lastSearchDate(input: PlacementInput, snapshot: ScheduleSnapshot, search: SlotSearch, from: IsoDate): IsoDate {
  const deadline = deadlineFor(input, snapshot)
  const horizon = addDays(from, SEARCH_HORIZON_DAYS)
  const candidates = [search.until, deadline ?? horizon].filter((d): d is IsoDate => !!d)
  return candidates.sort()[0]!
}

export interface PlacementDay extends DayFactors {
  date: IsoDate
  /** Pending minutes already on the day (plus what this proposal reserved), without the item being placed. */
  loadMinutes: number
  budgetMinutes: number
  /** `dayKey` of this day for the item: lower is better. */
  key: number[]
}

/** Every date in the window where this kind of item is allowed by the hard rules, judged for it. Never refuses for being busy. */
export function listPlacementDays(
  input: PlacementInput,
  snapshot: ScheduleSnapshot,
  search: SlotSearch = {}
): PlacementDay[] {
  const reserved = search.reserved ?? new Map<IsoDate, number>()
  const placed = search.placed
  if (placed?.size) snapshot = { ...snapshot, items: snapshot.items.map((i) => (placed.has(i.id) ? { ...i, scheduledDate: placed.get(i.id)! } : i)) }
  // Reserved sessions without a known item count as a default-size task; placed items are already in the snapshot.
  const reservedMinutes = (d: IsoDate) => (placed ? 0 : (reserved.get(d) ?? 0) * DEFAULT_ITEM_MINUTES)
  const from = search.from && search.from > snapshot.today ? search.from : snapshot.today
  const until = lastSearchDate(input, snapshot, search, from)
  const own = input.itemId != null ? snapshot.items.find((i) => i.id === input.itemId) : undefined
  const oneSubject = oneSubjectPerDay(snapshot)
  const minutes = own?.estMinutes ?? input.minutes ?? DEFAULT_ITEM_MINUTES
  const out: PlacementDay[] = []
  const rules = snapshot.rules ?? []

  for (let d = from; d <= until; d = addDays(d, 1)) {
    if (search.maxPerDay != null && (reserved.get(d) ?? 0) >= search.maxPerDay) continue
    if (!checkPlacement(input, d, snapshot).ok) continue
    let ruleRank = 0
    const task: RuleTask = {
      id: own?.id,
      subject: own?.subject ?? examById(input.examId, snapshot.exams)?.subject ?? input.subject ?? '',
      topic: own?.topicOrSection ?? input.topic ?? '',
      category: input.category,
      minutes,
      date: own?.scheduledDate ?? d,
      examId: input.examId
    }
    if (rules.length) {
      const ctx = buildContext(task, d, snapshot)
      ctx.day.minutes += reservedMinutes(d)
      const match = matchRules(ctx, rules)
      if (match.never.length) continue
      ruleRank = match.avoid.length ? 1 : match.prefer.length ? -1 : 0
    }
    const ownMinutes = own && own.status === 'pending' && own.scheduledDate === d ? minutes : 0
    const loadMinutes = dayLoadMinutes(d, snapshot) - ownMinutes + reservedMinutes(d)
    const budgetMinutes = dayBudgetMinutes(d, snapshot)
    const company = companyFor(task, occupantsOn(d, snapshot))
    const factors: DayFactors = {
      ...company,
      revisionDay: input.category === 'exam_prep' && d === search.reserveDate ? 'own' : company.revisionDay,
      rest: isNoStudyDay(d, snapshot),
      otherExam: input.category === 'exam_prep' && isReservedForOtherExam(d, input.examId, snapshot),
      ruleRank,
      over: Math.max(0, loadMinutes + minutes - budgetMinutes)
    }
    out.push({ date: d, loadMinutes, budgetMinutes, ...factors, key: dayKey(factors, oneSubject, search.newSession) })
  }
  return out
}

/** Best date for an item: the best-ranked allowed day, the earliest one on a tie. Null only when no date is allowed at all. */
export function findFirstFreeDate(
  input: PlacementInput,
  snapshot: ScheduleSnapshot,
  search: SlotSearch = {}
): IsoDate | null {
  let best: PlacementDay | null = null
  for (const d of listPlacementDays(input, snapshot, search)) {
    if (!best || compareKeys(d.key, best.key) < 0) best = d
  }
  return best?.date ?? null
}

export function reserve(reserved: Map<IsoDate, number>, date: IsoDate): void {
  reserved.set(date, (reserved.get(date) ?? 0) + 1)
}
