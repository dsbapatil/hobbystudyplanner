import type { IsoDate, ItemMove, ReshuffleOption, ScheduleSnapshot, StudyItem, UiText } from '../types/planner'
import { checkPlacement, examById, overdueItems } from './rules'
import { findFirstFreeDate, reserve } from './slots'

// Deterministic reshuffle options (design-review C3–C5). The agent may explain or refine these,
// but the app can always show them instantly without AI.

/**
 * Overdue homework and next-day prep are never moved: homework belongs to its own day and prep
 * is only useful the evening before. Both are parked automatically (they go to the catch-up list).
 * Returns the moves; the server applies them on app open.
 */
export function autoParkMoves(snapshot: ScheduleSnapshot): ItemMove[] {
  return overdueItems(snapshot)
    .filter((i) => i.category === 'homework' || i.category === 'next_day_prep')
    .map((i) => ({ itemId: i.id, newStatus: 'spillover' as const }))
}

/** Exam prep is the only category that gets reshuffled: overdue items, or items now on/after their exam date. */
export function reshuffleTargets(snapshot: ScheduleSnapshot): StudyItem[] {
  return snapshot.items.filter((i) => {
    if (i.category !== 'exam_prep' || i.status !== 'pending') return false
    if (i.scheduledDate < snapshot.today) return true
    const exam = examById(i.examId, snapshot.exams)
    return !!exam && i.scheduledDate >= exam.examDate
  })
}

/** Nearest exam first, then id for a stable order. */
function byUrgency(snapshot: ScheduleSnapshot) {
  const rank = (i: StudyItem) => examById(i.examId, snapshot.exams)?.examDate ?? '9999-12-31'
  return (a: StudyItem, b: StudyItem) => rank(a).localeCompare(rank(b)) || a.id - b.id
}

interface PlacementResult {
  moves: ItemMove[]
  unplacedItemIds: number[]
  dates: IsoDate[]
}

function place(
  items: StudyItem[],
  snapshot: ScheduleSnapshot,
  from: IsoDate,
  maxPerDay?: number
): PlacementResult {
  const reserved = new Map<IsoDate, number>()
  const moves: ItemMove[] = []
  const unplacedItemIds: number[] = []
  const dates: IsoDate[] = []

  for (const item of [...items].sort(byUrgency(snapshot))) {
    const date = findFirstFreeDate(
      { category: item.category, examId: item.examId, itemId: item.id },
      snapshot,
      { from, reserved, maxPerDay }
    )
    if (date) {
      reserve(reserved, date)
      moves.push({ itemId: item.id, newDate: date, newStatus: 'pending' })
      dates.push(date)
    } else {
      // No room before the deadline: never break the cap automatically, park it instead.
      unplacedItemIds.push(item.id)
      moves.push({ itemId: item.id, newStatus: 'spillover' })
    }
  }
  return { moves, unplacedItemIds, dates }
}

function sameMoves(a: ItemMove[], b: ItemMove[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export interface ReshuffleRequest {
  /** Items to reshuffle (only exam prep among them is used). Defaults to all overdue exam prep. */
  itemIds?: number[]
  /** First date to consider. Defaults to today (e.g. "didn't finish" uses tomorrow). */
  from?: IsoDate
}

/** Builds 2–3 options: fill next free slots, spread out (if different), park. */
export function buildReshuffleOptions(snapshot: ScheduleSnapshot, request: ReshuffleRequest = {}): ReshuffleOption[] {
  const targets = request.itemIds
    ? snapshot.items.filter((i) => request.itemIds!.includes(i.id) && i.category === 'exam_prep' && i.status !== 'done')
    : reshuffleTargets(snapshot)
  if (targets.length === 0) return []

  const from = request.from ?? snapshot.today
  const total = targets.length
  const options: ReshuffleOption[] = []

  const fill = place(targets, snapshot, from)
  if (fill.dates.length > 0) {
    const last = fill.dates.sort().at(-1)!
    options.push({
      id: 'fill_next',
      strategy: 'fill_next',
      title: { key: 'reshuffle.fillNext.title' },
      description: { key: 'reshuffle.fillNext.desc', params: { lastDate: last, placed: fill.dates.length, total } },
      moves: fill.moves,
      unplacedItemIds: fill.unplacedItemIds
    })
  }

  const spread = place(targets, snapshot, from, 1)
  if (spread.dates.length > 0 && !sameMoves(spread.moves, fill.moves)) {
    options.push({
      id: 'spread',
      strategy: 'spread',
      title: { key: 'reshuffle.spread.title' },
      description: { key: 'reshuffle.spread.desc', params: { placed: spread.dates.length, total } },
      moves: spread.moves,
      unplacedItemIds: spread.unplacedItemIds
    })
  }

  options.push({
    id: 'park',
    strategy: 'park',
    title: { key: 'reshuffle.park.title' },
    description: { key: 'reshuffle.park.desc', params: { total } },
    moves: targets.map((i) => ({ itemId: i.id, newStatus: 'spillover' as const })),
    unplacedItemIds: []
  })

  return options
}

// ---------- Validation of proposals coming from outside the rules (agent, client) ----------

export interface MoveValidation {
  valid: ItemMove[]
  invalid: Array<{ move: ItemMove; reason: UiText }>
}

/** Checks a set of moves together (they share the free slots). Order matters: first come, first served. */
export function validateMoves(moves: ItemMove[], snapshot: ScheduleSnapshot): MoveValidation {
  const reserved = new Map<IsoDate, number>()
  const result: MoveValidation = { valid: [], invalid: [] }

  for (const move of moves) {
    const item = snapshot.items.find((i) => i.id === move.itemId)
    if (!item) {
      result.invalid.push({ move, reason: { key: 'error.unknown_item' } })
      continue
    }
    if (move.newStatus === 'spillover' || move.newStatus === 'done') {
      result.valid.push(move)
      continue
    }
    const date = move.newDate ?? item.scheduledDate
    const check = checkPlacement({ category: item.category, examId: item.examId, itemId: item.id }, date, snapshot, reserved)
    if (!check.ok) {
      result.invalid.push({ move, reason: check.message ?? { key: 'error.not_allowed' } })
      continue
    }
    if (date !== item.scheduledDate || item.status === 'spillover') reserve(reserved, date)
    result.valid.push(move)
  }
  return result
}
