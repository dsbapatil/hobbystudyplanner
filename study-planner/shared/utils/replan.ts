import type { IsoDate, ItemMove, ScheduleSnapshot, StudyItem } from '../types/planner'
import { buildContext, matchRules } from './agenda-rules'
import { addDays, dateRange } from './dates'
import { companyFor, dayPenalty, itemPenalty, occupant, type Occupant } from './day-score'
import { checkPlacement, examById, isNoStudyDay, isReservedForOtherExam } from './rules'
import { dayBudgetMinutes, isRevisionItem, isVocabItem, isVocabSession, oneSubjectPerDay } from './workload'

/**
 * Replanning engine. Given what the student wants ("no maths today", "keep Saturday free"), it works out
 * complete alternative schedules, including all knock-on moves, and measures what each one costs.
 *
 * How: start from the current dates, then keep applying the single change (move an item, swap two items,
 * or push a topic and everything after it) that lowers the cost most, until nothing helps. Three sets of
 * weights give three different options. Pure and deterministic: no DB, no clock, no randomness.
 */

/** On these dates, do not study `subject` (or, without a subject, any exam prep). */
export interface Block {
  dates: IsoDate[]
  subject?: string
}

export type Style = 'balanced' | 'least_change' | 'light_days'

/** What a schedule is like. All numbers are about pending work from today on. */
export interface Metrics {
  heaviestDay: { date: IsoDate; minutes: number } | null
  /** Days with more planned minutes than the day's budget. */
  overloadedDays: Array<{ date: IsoDate; minutes: number; budget: number }>
  /** Extra subjects on the same day, summed over all days (0 = one subject per day). */
  subjectMixing: number
  /** Pairs of topics of one exam that are planned in the wrong order. */
  outOfOrder: number
  /** Exam prep that shares a day with another subject's revision session. */
  onOtherRevisionDay: number
}

export interface PlannedMove {
  itemId: number
  subject: string
  topic: string
  from: IsoDate
  /** null = does not fit before the exam, so it would be parked. */
  to: IsoDate | null
}

export interface ReplanOption {
  style: Style
  /** Ready for /api/reshuffle/apply. */
  moves: ItemMove[]
  /** The same moves, described for the model. */
  cascade: PlannedMove[]
  unplacedItemIds: number[]
  metrics: Metrics
}

export interface ReplanResult {
  /** The schedule as it is now: "do it as planned". */
  baseline: Metrics
  /** Best first. Empty when nothing needs to move. */
  options: ReplanOption[]
}

interface Weights {
  moved: number
  /** Per day an item is shifted away from its current date. */
  distance: number
  /** Per minute over a day's budget. */
  overload: number
  /** Per minute, squared and scaled: prefers even days. */
  uneven: number
  mixing: number
}

const WEIGHTS: Record<Style, Weights> = {
  balanced: { moved: 12, distance: 2, overload: 4, uneven: 1, mixing: 25 },
  least_change: { moved: 80, distance: 6, overload: 2, uneven: 0.2, mixing: 8 },
  light_days: { moved: 4, distance: 1, overload: 10, uneven: 5, mixing: 10 }
}

const UNPLACED = 100_000
const OUT_OF_ORDER = 400
const REVISION_MOVED = 1500
const REVISION_NOT_LAST = 500
const MAX_ROUNDS = 150
const MAX_CASCADE_HOPS = 12
/** How many allowed days before and after its current day an item is tried on in one step. */
const WINDOW = 7
const HORIZON_DAYS = 120

/** null = parked. */
type Plan = Map<number, IsoDate | null>

interface Problem {
  snapshot: ScheduleSnapshot
  /** Movable items, in study order (per exam: by id, the order the topics were created). */
  items: StudyItem[]
  allowed: Map<number, IsoDate[]>
  revision: Set<number>
  /** Short daily practice: spread out, no fixed order, fine next to another subject. */
  vocab: Set<number>
  /** Tasks that cannot move, per day. */
  fixedOn: Map<IsoDate, Occupant[]>
  /** Where the movable tasks are before this replan, per day. */
  currentOn: Map<IsoDate, Occupant[]>
  occupants: Map<number, Occupant>
  /** `${date}|${itemId}` for days that are better left to another subject's exam or revision. */
  reserved: Set<string>
  /** `${date}|${itemId}` -> 1 where an avoid rule of the student matches, -1 where a prefer rule does. */
  ruleRank: Map<string, number>
  /** Day budgets, cached: the search asks for them millions of times. */
  budget: (date: IsoDate) => number
  /** Minutes on each day that cannot move (homework, next-day prep). */
  fixedMinutes: Map<IsoDate, number>
}

function buildProblem(snapshot: ScheduleSnapshot, blocks: Block[], holdIds: ReadonlySet<number>): Problem {
  const items = snapshot.items
    .filter((i) => {
      if (i.kind !== 'exam_prep' || i.status !== 'pending' || i.id <= 0 || holdIds.has(i.id) || isVocabSession(i)) return false
      const exam = examById(i.examId, snapshot.exams)
      return !!exam && exam.examDate > snapshot.today
    })
    .sort((a, b) => a.id - b.id)
  const movable = new Set(items.map((i) => i.id))

  const fixedMinutes = new Map<IsoDate, number>()
  const fixedOn = new Map<IsoDate, Occupant[]>()
  const currentOn = new Map<IsoDate, Occupant[]>()
  const occupants = new Map<number, Occupant>()
  for (const i of snapshot.items) {
    if (i.status !== 'pending') continue
    const o = occupant(i)
    occupants.set(i.id, o)
    if (i.scheduledDate < snapshot.today) continue
    if (movable.has(i.id)) add(currentOn, i.scheduledDate, o)
    else {
      add(fixedOn, i.scheduledDate, o)
      fixedMinutes.set(i.scheduledDate, (fixedMinutes.get(i.scheduledDate) ?? 0) + i.estMinutes)
    }
  }

  const rules = snapshot.rules ?? []
  const fixed = rules.length ? { ...snapshot, items: snapshot.items.filter((i) => !movable.has(i.id)) } : snapshot
  const ruleRank = new Map<string, number>()
  const allowedByRules = (item: StudyItem, d: IsoDate) => {
    if (!rules.length) return true
    const task = { id: item.id, subject: item.subject, topic: item.topicOrSection, kind: item.kind, minutes: item.estMinutes, date: item.scheduledDate, examId: item.examId }
    const match = matchRules(buildContext(task, d, fixed), rules)
    if (match.never.length) return false
    const rank = match.avoid.length ? 1 : match.prefer.length ? -1 : 0
    if (rank) ruleRank.set(`${d}|${item.id}`, rank)
    return true
  }

  const allowed = new Map<number, IsoDate[]>()
  for (const item of items) {
    const exam = examById(item.examId, snapshot.exams)!
    const last = [addDays(exam.examDate, -1), addDays(snapshot.today, HORIZON_DAYS)].sort()[0]!
    allowed.set(
      item.id,
      dateRange(snapshot.today, last).filter(
        (d) =>
          !isNoStudyDay(d, snapshot) &&
          checkPlacement({ kind: 'exam_prep', examId: item.examId, itemId: item.id }, d, snapshot).ok &&
          !blocks.some((b) => b.dates.includes(d) && (!b.subject || same(b.subject, item.subject))) &&
          allowedByRules(item, d)
      )
    )
  }
  const budgets = new Map<IsoDate, number>()
  const budget = (date: IsoDate) => {
    let b = budgets.get(date)
    if (b === undefined) budgets.set(date, (b = dayBudgetMinutes(date, snapshot)))
    return b
  }
  const revision = new Set(items.filter(isRevisionItem).map((i) => i.id))
  const vocab = new Set(items.filter(isVocabItem).map((i) => i.id))
  const reserved = new Set<string>()
  for (const item of items) {
    for (const d of allowed.get(item.id)!) if (isReservedForOtherExam(d, item.examId, snapshot)) reserved.add(`${d}|${item.id}`)
  }
  return { snapshot, items, allowed, revision, vocab, fixedOn, currentOn, occupants, reserved, ruleRank, budget, fixedMinutes }
}

function add(m: Map<IsoDate, Occupant[]>, date: IsoDate, o: Occupant): void {
  const list = m.get(date)
  if (list) list.push(o)
  else m.set(date, [o])
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

interface Measured {
  metrics: Metrics
  minutes: Map<IsoDate, number>
  /** Everything on each day under this plan. */
  on: Map<IsoDate, Occupant[]>
  /** Subjects per day, for mixing: vocab practice is no subject. */
  subjects: Map<IsoDate, Set<string>>
}

function measure(p: Problem, plan: Plan): Measured {
  const minutes = new Map(p.fixedMinutes)
  const on = new Map<IsoDate, Occupant[]>()
  for (const [date, list] of p.fixedOn) on.set(date, [...list])
  for (const item of p.items) {
    const date = plan.get(item.id)
    if (!date || date < p.snapshot.today) continue
    minutes.set(date, (minutes.get(date) ?? 0) + item.estMinutes)
    add(on, date, p.occupants.get(item.id)!)
  }
  const subjects = new Map<IsoDate, Set<string>>()
  let subjectMixing = 0
  for (const [date, list] of on) {
    const set = new Set(list.filter((o) => o.kind === 'exam_prep').map((o) => o.subject))
    subjects.set(date, set)
    subjectMixing += Math.max(0, set.size - 1)
  }

  let outOfOrder = 0
  let onOtherRevisionDay = 0
  for (const [n, a] of p.items.entries()) {
    const da = plan.get(a.id)
    if (!da) continue
    if (companyFor(taskOf(a), on.get(da) ?? []).revisionDay === 'other' || p.reserved.has(`${da}|${a.id}`)) onOtherRevisionDay++
    if (p.revision.has(a.id) || p.vocab.has(a.id)) continue
    for (let k = n + 1; k < p.items.length; k++) {
      const b = p.items[k]!
      if (b.examId !== a.examId) continue
      const db = plan.get(b.id)
      if (db && !p.revision.has(b.id) && !p.vocab.has(b.id) && db < da) outOfOrder++
    }
  }

  let heaviestDay: Metrics['heaviestDay'] = null
  const overloadedDays: Metrics['overloadedDays'] = []
  for (const [date, m] of [...minutes].sort(([a], [b]) => a.localeCompare(b))) {
    if (!heaviestDay || m > heaviestDay.minutes) heaviestDay = { date, minutes: m }
    const budget = p.budget(date)
    if (m > budget) overloadedDays.push({ date, minutes: m, budget })
  }

  return { metrics: { heaviestDay, overloadedDays, subjectMixing, outOfOrder, onOtherRevisionDay }, minutes, on, subjects }
}

const taskOf = (i: StudyItem) => ({ id: i.id, subject: i.subject, topic: i.topicOrSection, kind: i.kind })

function cost(p: Problem, plan: Plan, w: Weights): number {
  const { metrics, minutes, on, subjects } = measure(p, plan)
  const oneSubject = oneSubjectPerDay(p.snapshot)
  let total = metrics.outOfOrder * OUT_OF_ORDER

  for (const [date, m] of minutes) {
    total += dayPenalty({ minutes: m, fixedMinutes: p.fixedMinutes.get(date) ?? 0, budget: p.budget(date), subjects: subjects.get(date)?.size ?? 0 }, w, oneSubject)
  }

  for (const item of p.items) {
    const date = plan.get(item.id)
    if (!date) {
      total += UNPLACED
      continue
    }
    const moved = date !== item.scheduledDate
    // A task that moves is judged against who is there now and who will be, so moving others away is never rewarded.
    const there = on.get(date) ?? []
    const company = companyFor(taskOf(item), moved ? [...there, ...(p.currentOn.get(date) ?? []).filter((o) => !there.some((t) => t.id === o.id))] : there)
    total += itemPenalty({ ...company, otherExam: p.reserved.has(`${date}|${item.id}`), ruleRank: p.ruleRank.get(`${date}|${item.id}`) ?? 0 }, moved, oneSubject)
    if (moved) {
      const from = item.scheduledDate < p.snapshot.today ? p.snapshot.today : item.scheduledDate
      total += w.moved + w.distance * Math.abs(Date.parse(date) - Date.parse(from)) / 86_400_000
      if (p.revision.has(item.id)) total += REVISION_MOVED
    }
    if (p.revision.has(item.id) && p.items.some((o) => o.id !== item.id && !p.vocab.has(o.id) && o.examId === item.examId && (plan.get(o.id) ?? '') >= date)) {
      total += REVISION_NOT_LAST
    }
  }
  return total
}

/** Current dates where they are still allowed; otherwise the nearest allowed date, or parked. */
function startingPlan(p: Problem): Plan {
  const plan: Plan = new Map()
  for (const item of p.items) {
    const days = p.allowed.get(item.id)!
    plan.set(item.id, days.find((d) => d >= item.scheduledDate) ?? days.at(-1) ?? null)
  }
  return plan
}

/** The plans one step away from `plan`, grouped by the item the step starts from. */
function steps(p: Problem, plan: Plan, n: number): Plan[] {
  const item = p.items[n]!
  const date = plan.get(item.id)
  const out: Plan[] = []
  const days = p.allowed.get(item.id)!
  const at = date ? days.indexOf(date) : 0
  for (const d of date ? days.slice(Math.max(0, at - WINDOW), at + WINDOW + 1) : days) {
    if (d !== date) out.push(new Map(plan).set(item.id, d))
  }
  if (!date) return out
  for (const other of p.items.slice(n + 1)) {
    const d = plan.get(other.id)
    if (d && d !== date && p.allowed.get(item.id)!.includes(d) && p.allowed.get(other.id)!.includes(date)) {
      out.push(new Map(plan).set(item.id, d).set(other.id, date))
    }
  }
  const chain = cascade(p, plan, item, date)
  if (chain) out.push(chain)
  return out
}

/**
 * Move an item to its next allowed day. If that day gets too full, its last topic (of any subject) moves on to
 * its own next day, and so on until everything fits. This is how one change ripples through the week.
 */
function cascade(p: Problem, plan: Plan, item: StudyItem, date: IsoDate): Plan | null {
  if (p.revision.has(item.id)) return null
  const next = new Map(plan)
  let moving = item
  let from = date
  for (let hop = 0; hop < MAX_CASCADE_HOPS; hop++) {
    const to = p.allowed.get(moving.id)!.find((d) => d > from)
    if (!to) return null
    next.set(moving.id, to)
    let minutes = p.fixedMinutes.get(to) ?? 0
    let last: StudyItem | null = null
    for (const other of p.items) {
      if (next.get(other.id) !== to) continue
      minutes += other.estMinutes
      if (!p.revision.has(other.id) && !p.vocab.has(other.id)) last = other
    }
    if (minutes <= p.budget(to) || !last) return next
    moving = last
    from = to
  }
  return next
}

function search(p: Problem, start: Plan, w: Weights): Plan {
  let best = start
  let bestCost = cost(p, best, w)
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let improved = false
    for (let n = 0; n < p.items.length; n++) {
      let step: Plan | null = null
      for (const candidate of steps(p, best, n)) {
        const c = cost(p, candidate, w)
        if (c < bestCost - 1e-6) {
          bestCost = c
          step = candidate
        }
      }
      if (step) {
        best = step
        improved = true
      }
    }
    if (!improved) break
  }
  return best
}

export function findOptions(snapshot: ScheduleSnapshot, blocks: Block[] = [], holdIds: ReadonlySet<number> = new Set()): ReplanResult {
  const p = buildProblem(snapshot, blocks, holdIds)
  const current: Plan = new Map(p.items.map((i) => [i.id, i.scheduledDate]))
  const baseline = measure(p, current).metrics
  const start = startingPlan(p)

  const options: ReplanOption[] = []
  const seen = new Set<string>()
  for (const style of ['balanced', 'least_change', 'light_days'] as const) {
    const plan = search(p, start, WEIGHTS[style])
    const changed = p.items.filter((i) => plan.get(i.id) !== i.scheduledDate)
    if (changed.length === 0) continue
    const cascade: PlannedMove[] = changed
      .map((i) => ({ itemId: i.id, subject: i.subject, topic: i.topicOrSection, from: i.scheduledDate, to: plan.get(i.id) ?? null }))
      .sort((a, b) => (a.to ?? '9999').localeCompare(b.to ?? '9999') || a.itemId - b.itemId)
    const key = JSON.stringify(cascade)
    if (seen.has(key)) continue
    seen.add(key)
    options.push({
      style,
      cascade,
      moves: cascade.map((m) => (m.to ? { itemId: m.itemId, newDate: m.to, newStatus: 'pending' } : { itemId: m.itemId, newStatus: 'spillover' })),
      unplacedItemIds: cascade.filter((m) => !m.to).map((m) => m.itemId),
      metrics: measure(p, plan).metrics
    })
  }
  return { baseline, options }
}
