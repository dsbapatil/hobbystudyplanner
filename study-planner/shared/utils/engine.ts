import { taskType } from './workload'
import type { IsoDate, Locale, ProposedChange, ScheduleSnapshot, UiText, WeekdayKey } from '../types/planner'
import { checkAgenda, type AgendaStatus } from './agenda'
import { summarizeChange } from './change-summary'
import { isOverridable, planChanges, type ChangeError, type PlanChangesResult, type RuleViolation } from './changes'
import { examById } from './rules'
import { findOptions } from './replan'
import { findFirstFreeDate } from './slots'

/**
 * Scheduling engine (spec 6.1.3): `propose` turns requested changes into up to 3 complete options and writes
 * nothing; `planSchedule` validates the option the student picked. A thin layer over planChanges, checkAgenda and
 * the replan solver.
 */

/** This request only, never saved. They limit where impacted tasks may go. */
export interface ProposeParams {
  excludeDates?: IsoDate[]
  excludeWeekdays?: WeekdayKey[]
  maxMinutesPerDay?: number
}

export interface AgendaWarning {
  /** in_past, homework_fixed, category_not_allowed, after_exam_deadline, no_study_day, student_rule, doesnt_fit, day_too_full, prep_parked */
  code: string
  text: UiText
}

export interface AgendaOption {
  id: string
  recommended: boolean
  /** The requested changes first, then the impacted ones. Send as is to /api/agenda/schedule. */
  changes: ProposedChange[]
  warnings: AgendaWarning[]
  needsOverride: boolean
  /** Positions in `changes` that break a rule. Send back with `override: true` once the student said yes. */
  overrideIndexes: number[]
}

export interface Assessment {
  /** Of the first option. needs_override = every option breaks a rule; invalid = the request cannot be done at all. */
  status: AgendaStatus | 'needs_override' | 'invalid'
  /** invalid: the error code and the position of the change that failed. */
  error?: ChangeError
  index?: number
}

export interface ProposeResult {
  assessment: Assessment
  options: AgendaOption[]
}

export interface ProposeContext {
  subjects?: string[]
  locale: Locale
}

/** Upper bound for one option: the request (max 20) plus everything it pushes around. */
export const MAX_SCHEDULE_CHANGES = 100
const MAX_OPTIONS = 3

/** Request params as temporary `never` rules, so placement and the replan solver honour them like any other rule. */
function withParams(snapshot: ScheduleSnapshot, params: ProposeParams): ScheduleSnapshot {
  const conditions = [
    ...(params.excludeDates ?? []).map((d) => `day.date == "${d}"`),
    ...(params.excludeWeekdays ?? []).map((d) => `day.weekday == "${d}"`),
    ...(params.maxMinutesPerDay != null ? [`day.minutes > ${Math.floor(params.maxMinutesPerDay)}`] : [])
  ]
  if (!conditions.length) return snapshot
  const extra = conditions.map((condition, n) => ({ id: -1000 - n, action: 'never' as const, condition, remark: '' }))
  return { ...snapshot, rules: [...(snapshot.rules ?? []), ...extra] }
}

/** For the engine, what was asked for counts as pinned: it plans around those items and never moves them. */
function holdAsked(snapshot: ScheduleSnapshot, asked: Set<number>): ScheduleSnapshot {
  return { ...snapshot, items: snapshot.items.map((i) => (i.id <= 0 || asked.has(i.id) ? { ...i, pinned: true } : i)) }
}

interface Move {
  itemId: number
  /** null = park it. */
  to: IsoDate | null
}

function moveChanges(moves: Move[], snapshot: ScheduleSnapshot, locale: Locale): ProposedChange[] {
  return moves.map((m) => {
    if (!m.to && isVocab(m.itemId, snapshot)) {
      // Vocab practice with no free day left is dropped, not parked: there is nothing to catch up.
      const body = { op: 'delete_item' as const, itemId: m.itemId }
      return { ...body, summary: summarizeChange(body, snapshot, locale) }
    }
    const body = { op: 'update_item' as const, itemId: m.itemId, patch: m.to ? { scheduledDate: m.to } : { status: 'spillover' as const } }
    return { ...body, summary: summarizeChange(body, snapshot, locale) }
  })
}

function isVocab(itemId: number, snapshot: ScheduleSnapshot): boolean {
  const item = snapshot.items.find((i) => i.id === itemId)
  return !!item && taskType(item.topicOrSection) === 'vocab'
}

function formatDay(date: IsoDate, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'nl' ? 'nl-NL' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}

function violationWarnings(violations: RuleViolation[], after: ScheduleSnapshot): AgendaWarning[] {
  return violations.flatMap((v): AgendaWarning[] => {
    if (v.error === 'student_rule') {
      return (v.remarks?.length ? v.remarks : ['']).map((remark) => ({ code: 'student_rule', text: remark ? { text: remark } : { key: 'error.student_rule' } }))
    }
    const exam = examById(after.items.find((i) => i.id === v.itemId)?.examId ?? null, after.exams)
    return [{ code: v.error, text: v.error === 'after_exam_deadline' ? { key: 'error.after_exam_deadline', params: { subject: exam?.subject ?? '' } } : { key: `error.${v.error}` } }]
  })
}

type Failure = { ok: false; error: ChangeError; index: number }
type Planned = { ok: true; plan: Extract<PlanChangesResult, { ok: true }> } | Failure
type Candidate = { option: Omit<AgendaOption, 'id' | 'recommended'>; status: AgendaStatus }

/** Plans `changes`, marking those of the first `requestedCount` that break a planning rule as overridden. */
function planAllowing(changes: ProposedChange[], requestedCount: number, snapshot: ScheduleSnapshot, ctx: ProposeContext, checkRules: boolean): Planned {
  const override = new Set<number>()
  for (;;) {
    const plan = planChanges(changes, snapshot, { subjects: ctx.subjects, override, checkRules, maxChanges: MAX_SCHEDULE_CHANGES })
    if (plan.ok) return { ok: true, plan }
    const breakable = isOverridable(plan.error) || plan.error === 'student_rule'
    if (!breakable || plan.index >= requestedCount || override.has(plan.index)) return { ok: false, error: plan.error, index: plan.index }
    override.add(plan.index)
  }
}

/**
 * Validates `requested` + `moves` as a whole and turns them into an option. Only requested changes may need an
 * override; an impacted move that breaks a rule makes the whole option invalid.
 */
function finalize(
  requested: ProposedChange[],
  moves: Move[],
  requestedAfter: ScheduleSnapshot,
  snapshot: ScheduleSnapshot,
  ctx: ProposeContext
): { ok: true; option: Candidate['option'] } | Failure {
  const changes = [...requested, ...moveChanges(moves, requestedAfter, ctx.locale)]
  const all = planAllowing(changes, requested.length, snapshot, ctx, true)
  if (!all.ok) return all
  const overrideIndexes = [...new Set(all.plan.violations.map((v) => v.index))].sort((a, b) => a - b)
  if (moves.length && overrideIndexes.length) {
    // A move that puts a requested change in breach of a rule is at fault itself: it may not ride on an override.
    const alone = planAllowing(requested, requested.length, snapshot, ctx, true)
    const own = new Set(alone.ok ? alone.plan.violations.map((v) => v.index) : [])
    for (const v of all.plan.violations) {
      if (own.has(v.index)) continue
      const date = all.plan.snapshot.items.find((i) => i.id === v.itemId)?.scheduledDate
      const at = moves.findLastIndex((m) => m.to !== null && m.to === date)
      if (at >= 0) return { ok: false, error: v.error, index: requested.length + at }
    }
  }
  const warnings = violationWarnings(all.plan.violations, all.plan.snapshot)
  if (requested.some((c) => c.op === 'set_day')) {
    // A holiday sets next-day prep aside without a change of its own: say so before the student says yes.
    const asked = new Set(requested.flatMap((c) => (c.op === 'update_item' ? [c.itemId] : [])))
    const count = snapshot.items.filter((i) => i.status === 'pending' && !asked.has(i.id) && requestedAfter.items.find((x) => x.id === i.id)?.status === 'spillover').length
    if (count) warnings.push({ code: 'prep_parked', text: { key: 'agenda.warning.prep_parked', params: { count } } })
  }
  for (const m of moves) {
    if (m.to || isVocab(m.itemId, requestedAfter)) continue
    const topic = requestedAfter.items.find((i) => i.id === m.itemId)?.topicOrSection ?? ''
    warnings.push({ code: 'doesnt_fit', text: { key: 'agenda.warning.doesnt_fit', params: { topic } } })
  }
  return { ok: true, option: { changes, warnings, needsOverride: overrideIndexes.length > 0, overrideIndexes } }
}

type Built = ({ ok: true; requestedAfter: ScheduleSnapshot; asked: Set<number>; impacted: Move[] } & Candidate) | Failure

function build(requested: ProposedChange[], snapshot: ScheduleSnapshot, params: ProposeParams, ctx: ProposeContext): Built {
  // What the agenda looks like when only the request is applied.
  const own = planAllowing(requested, requested.length, snapshot, ctx, false)
  if (!own.ok) return own
  const asked = new Set(requested.flatMap((c) => (c.op === 'update_item' ? [c.itemId] : [])))
  const after = own.plan.snapshot
  const check = checkAgenda(withParams(holdAsked(snapshot, asked), params), withParams(holdAsked(after, asked), params))

  // One move per item: a later repair of the same item replaces the earlier one.
  const last = new Map(check.repairs.map((r) => [r.itemId, r.to]))
  const impacted: Move[] = [...last].map(([itemId, to]) => ({ itemId, to }))
  let done = finalize(requested, impacted, after, snapshot, ctx)
  // Moves are found one by one; a later one can fill a day so that an earlier one now breaks a rule. Park that one.
  while (!done.ok && done.index >= requested.length) {
    const move = impacted[done.index - requested.length]
    if (!move || move.to === null) break
    move.to = null
    done = finalize(requested, impacted, after, snapshot, ctx)
  }
  if (!done.ok) return done
  for (const date of check.fullDays) done.option.warnings.push({ code: 'day_too_full', text: { key: 'agenda.warning.day_too_full', params: { date: formatDay(date, ctx.locale) } } })
  return { ok: true, status: impacted.some((m) => !m.to) ? 'doesnt_fit' : check.status, requestedAfter: after, asked, impacted, option: done.option }
}

/** The same request on the best day that breaks nothing. Only for a request that puts one task on one day. */
function otherDay(changes: ProposedChange[], snapshot: ScheduleSnapshot, params: ProposeParams, ctx: ProposeContext): ProposedChange[] | null {
  const [change, ...rest] = changes
  if (!change || rest.length) return null
  if (change.op === 'add_item') {
    const i = change.item
    if (i.category === 'homework') return null
    const date = findFirstFreeDate({ category: i.category, examId: i.examId, subject: i.subject, topic: i.topicOrSection, minutes: i.estMinutes }, withParams(snapshot, params))
    if (!date || date === i.date) return null
    const body = { ...change, item: { ...i, date } }
    return [{ ...body, summary: summarizeChange(body, snapshot, ctx.locale) }]
  }
  if (change.op === 'update_item' && change.patch.scheduledDate) {
    const item = snapshot.items.find((i) => i.id === change.itemId)
    if (!item || item.category === 'homework') return null
    const date = findFirstFreeDate({ category: item.category, examId: item.examId, itemId: item.id }, withParams(snapshot, params))
    if (!date || date === change.patch.scheduledDate || date === item.scheduledDate) return null
    const body = { ...change, patch: { ...change.patch, scheduledDate: date } }
    return [{ ...body, summary: summarizeChange(body, snapshot, ctx.locale) }]
  }
  return null
}

const optionKey = (changes: ProposedChange[]) => JSON.stringify(changes.map(({ summary: _summary, ...c }) => JSON.stringify(c)).sort())

export function propose(changes: ProposedChange[], snapshot: ScheduleSnapshot, params: ProposeParams, ctx: ProposeContext): ProposeResult {
  const first = build(changes, snapshot, params, ctx)
  if (!first.ok) return { assessment: { status: 'invalid', error: first.error, index: first.index }, options: [] }

  const asAsked: Candidate = { option: first.option, status: first.status }
  const found: Candidate[] = [asAsked]

  if (first.option.needsOverride || first.impacted.length || first.option.warnings.length) {
    const alternative = otherDay(changes, snapshot, params, ctx)
    const built = alternative ? build(alternative, snapshot, params, ctx) : null
    if (built?.ok && !built.option.needsOverride) found.push({ option: built.option, status: built.status })
  }

  if (first.impacted.length) {
    const replan = findOptions(withParams(holdAsked(first.requestedAfter, first.asked), params))
    const order = ['least_change', 'balanced', 'light_days']
    for (const alt of [...replan.options].sort((a, b) => order.indexOf(a.style) - order.indexOf(b.style))) {
      const moves: Move[] = alt.cascade.map((m) => ({ itemId: m.itemId, to: m.to }))
      const done = finalize(changes, moves, first.requestedAfter, snapshot, ctx)
      if (done.ok) found.push({ option: done.option, status: alt.unplacedItemIds.length ? 'doesnt_fit' : 'fixed' })
    }
  }

  const seen = new Set<string>()
  const unique = found.filter(({ option }) => {
    const key = optionKey(option.changes)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  // Options that break nothing first, then the ones where not everything fits, then rule-breaking ones.
  const rank = (c: Candidate) => (c.option.needsOverride ? 2 : c.status === 'doesnt_fit' ? 1 : 0)
  const sorted = [...unique].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_OPTIONS)
  // The request as asked is always offered.
  if (!sorted.includes(asAsked)) sorted[sorted.length - 1] = asAsked

  const best = sorted[0]!
  return {
    assessment: { status: best.option.needsOverride ? 'needs_override' : best.status },
    options: sorted.map((c, n) => ({ id: 'abc'[n]!, recommended: n === 0 && !c.option.needsOverride, ...c.option }))
  }
}

/** Validates what /api/agenda/schedule is about to write. Only `overrideIndexes` may break planning rules. */
export function planSchedule(
  changes: ProposedChange[],
  snapshot: ScheduleSnapshot,
  opts: { subjects?: string[]; override?: boolean; overrideIndexes?: number[] }
): { ok: true; plan: Extract<PlanChangesResult, { ok: true }> } | { ok: false; error: ChangeError | 'needs_override'; index: number } {
  const override = new Set(opts.override ? (opts.overrideIndexes ?? []) : [])
  const plan = planChanges(changes, snapshot, { subjects: opts.subjects, override, checkRules: true, maxChanges: MAX_SCHEDULE_CHANGES })
  if (plan.ok) return { ok: true, plan }
  const askable = (isOverridable(plan.error) || plan.error === 'student_rule') && !override.has(plan.index)
  return { ok: false, index: plan.index, error: askable ? 'needs_override' : plan.error }
}

// ---------- Fingerprint ----------

/** cyrb53: small, deterministic, non-cryptographic string hash. */
function hash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)
}

/** Changes when anything the scheduling depends on changes. Notes and exam colors do not count. */
export function fingerprint(snapshot: ScheduleSnapshot): string {
  const byId = <T extends { id: number }>(list: readonly T[]) => [...list].sort((a, b) => a.id - b.id)
  const slots = snapshot.defaultSlots ?? {}
  return hash(JSON.stringify([
    snapshot.today,
    byId(snapshot.items).map((i) => [i.id, i.scheduledDate, i.subject, i.category, i.topicOrSection, i.status, i.examId, i.estMinutes, i.pinned === true]),
    byId(snapshot.exams).map((e) => [e.id, e.subject, e.title, e.examDate]),
    [...snapshot.overrides].sort((a, b) => a.date.localeCompare(b.date)).map((o) => [o.date, o.dayType, o.maxSlots]),
    byId(snapshot.commitments ?? []).map((c) => [c.id, c.name, c.minutes, c.weekday, c.date]),
    byId(snapshot.rules ?? []).map((r) => [r.id, r.action, r.condition, r.remark]),
    Object.keys(slots).sort().map((k) => [k, slots[k as keyof typeof slots]])
  ]))
}
