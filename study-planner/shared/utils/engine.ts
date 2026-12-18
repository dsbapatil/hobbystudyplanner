import type { IsoDate, Locale, ProposedChange, ScheduleSnapshot, StudySession, UiText, WeekdayKey } from '../types/planner'
import { checkAgenda, type AgendaStatus } from './agenda'
import { summarizeChange } from './change-summary'
import { planChanges, type ChangeError, type PlanChangesResult } from './changes'
import { effectiveDayType, effectiveSession } from './rules'
import { findOptions } from './replan'
import { findFirstFreeDate } from './slots'
import { dayBudgetMinutes, dayLoadMinutes, isVocabSession, isRevisionItem } from './workload'

/**
 * Scheduling engine (03-scheduling-engine.md): `propose` turns requested changes into up to 3 complete options
 * and writes nothing; `planSchedule` validates the option the student picked. No override flag, no pinning.
 */

/** This request only, never saved. They limit where impacted tasks may go. */
export interface ProposeParams {
  excludeDates?: IsoDate[]
  excludeWeekdays?: WeekdayKey[]
  maxMinutesPerDay?: number
  /** Student insisted on exactly this ("put it on Saturday anyway"): hard rules only, no knock-on moves. */
  direct?: boolean
}

export interface AgendaWarning {
  /** doesnt_fit, day_too_full, uses_extended, uses_max, over_capacity */
  code: string
  text: UiText
}

export interface OptionImpact {
  affectedDays: IsoDate[]
  additionalMinutes: number
  moved: number
  usesExtended: boolean
  usesMax: boolean
}

export interface AgendaOption {
  id: string
  recommended: boolean
  /** The requested changes first, then the impacted ones (including any session escalations). */
  changes: ProposedChange[]
  warnings: AgendaWarning[]
  impact: OptionImpact
}

export type ProposeStatus = 'CONFIRM' | 'OPTIONS' | 'NEEDS_DATES' | 'BLOCKED'

export interface Assessment {
  status: AgendaStatus | 'invalid' | 'blocked'
  error?: ChangeError
  index?: number
}

export interface ProposeResult {
  status: ProposeStatus
  assessment: Assessment
  options: AgendaOption[]
  blocked?: { reason: UiText; hint?: UiText }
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

interface Move {
  itemId: number
  /** null = could not fit before deadline / inside window. */
  to: IsoDate | null
}

function moveChanges(moves: Move[], snapshot: ScheduleSnapshot, locale: Locale): ProposedChange[] {
  return moves.map((m) => {
    // A displaced vocab session is a few minutes inside a study session: it is cancelled, never moved.
    if (isVocab(m.itemId, snapshot)) {
      const body = { op: 'delete_item' as const, itemId: m.itemId }
      return { ...body, summary: summarizeChange(body, snapshot, locale) }
    }
    const body = { op: 'update_item' as const, itemId: m.itemId, patch: m.to ? { scheduledDate: m.to } : { status: 'spillover' as const } }
    return { ...body, summary: summarizeChange(body, snapshot, locale) }
  })
}

function isVocab(itemId: number, snapshot: ScheduleSnapshot): boolean {
  const item = snapshot.items.find((i) => i.id === itemId)
  return !!item && isVocabSession(item)
}

function formatDay(date: IsoDate, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'nl' ? 'nl-NL' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}

type Failure = { ok: false; error: ChangeError; index: number }
type Candidate = { option: Omit<AgendaOption, 'id' | 'recommended'>; status: AgendaStatus }

/**
 * Computes impact metrics for an option by comparing `before` and `after` snapshots.
 */
function computeImpact(before: ScheduleSnapshot, after: ScheduleSnapshot, changes: ProposedChange[], movedCount: number): OptionImpact {
  const affected = new Set<IsoDate>()
  let usesExtended = false
  let usesMax = false
  for (const c of changes) {
    if (c.op === 'add_item') affected.add(c.item.date)
    else if (c.op === 'update_item') {
      const prev = before.items.find((i) => i.id === c.itemId)
      if (prev) affected.add(prev.scheduledDate)
      if (c.patch.scheduledDate) affected.add(c.patch.scheduledDate)
    } else if (c.op === 'delete_item') {
      const prev = before.items.find((i) => i.id === c.itemId)
      if (prev) affected.add(prev.scheduledDate)
    } else if (c.op === 'set_day') {
      affected.add(c.startDate)
      if (c.session === 'extended') usesExtended = true
      if (c.session === 'max') usesMax = true
    }
  }
  let additionalMinutes = 0
  for (const d of affected) {
    const diff = dayLoadMinutes(d, after) - dayLoadMinutes(d, before)
    if (diff > 0) additionalMinutes += diff
  }
  return {
    affectedDays: [...affected].sort(),
    additionalMinutes,
    moved: movedCount,
    usesExtended,
    usesMax
  }
}

/**
 * Escalation ladder for over-budget days (03-scheduling-engine.md section 5.1 steps 3 & 4):
 * - First try `extended` (170 min) on school days, working backwards from the latest date.
 * - Then try `max` (240 min), preferring weekend/vacation days before school days.
 */
function escalateFullDays(
  fullDays: IsoDate[],
  snapshot: ScheduleSnapshot,
  locale: Locale
): { escalations: ProposedChange[]; remainingFull: IsoDate[] } {
  const escalations: ProposedChange[] = []
  const remainingFull: IsoDate[] = []
  // Order: weekends/vacations first for max, school days backwards for extended.
  const sorted = [...fullDays].sort((a, b) => b.localeCompare(a))
  for (const date of sorted) {
    const load = dayLoadMinutes(date, snapshot)
    const dayType = effectiveDayType(date, snapshot.overrides)
    const curSession = effectiveSession(date, snapshot.overrides)
    let chosen: StudySession | null = null
    if (dayType === 'school' && curSession === 'normal' && load <= dayBudgetMinutes(date, snapshot, 'extended')) {
      chosen = 'extended'
    } else if (curSession !== 'max' && load <= dayBudgetMinutes(date, snapshot, 'max')) {
      chosen = 'max'
    }
    if (chosen) {
      const body = { op: 'set_day' as const, startDate: date, endDate: date, session: chosen }
      escalations.push({ ...body, summary: summarizeChange(body, snapshot, locale) })
    } else {
      remainingFull.push(date)
    }
  }
  return { escalations, remainingFull }
}

function finalize(
  requested: ProposedChange[],
  moves: Move[],
  escalations: ProposedChange[],
  requestedAfter: ScheduleSnapshot,
  snapshot: ScheduleSnapshot,
  ctx: ProposeContext,
  checkRules: boolean
): { ok: true; option: Candidate['option']; after: ScheduleSnapshot } | Failure {
  const changes = [...requested, ...moveChanges(moves, requestedAfter, ctx.locale), ...escalations]
  const all = planChanges(changes, snapshot, { subjects: ctx.subjects, locale: ctx.locale, checkRules, maxChanges: MAX_SCHEDULE_CHANGES })
  if (!all.ok) return { ok: false, error: all.error, index: all.index }
  const warnings: AgendaWarning[] = []
  for (const m of moves) {
    if (m.to || isVocab(m.itemId, requestedAfter)) continue
    const topic = requestedAfter.items.find((i) => i.id === m.itemId)?.topicOrSection ?? ''
    warnings.push({ code: 'doesnt_fit', text: { key: 'agenda.warning.doesnt_fit', params: { topic } } })
  }
  const impact = computeImpact(snapshot, all.snapshot, changes, moves.length)
  if (impact.usesExtended) warnings.push({ code: 'uses_extended', text: { key: 'agenda.warning.uses_extended' } })
  if (impact.usesMax) warnings.push({ code: 'uses_max', text: { key: 'agenda.warning.uses_max' } })
  return { ok: true, option: { changes, warnings, impact }, after: all.snapshot }
}

type Built = ({ ok: true; requestedAfter: ScheduleSnapshot; asked: Set<number>; impacted: Move[]; blockedByWindow: boolean } & Candidate) | Failure

function build(requested: ProposedChange[], snapshot: ScheduleSnapshot, params: ProposeParams, ctx: ProposeContext): Built {
  // Validate hard rules (and soft rules unless direct).
  const own = planChanges(requested, snapshot, { subjects: ctx.subjects, locale: ctx.locale, checkRules: !params.direct, maxChanges: MAX_SCHEDULE_CHANGES })
  if (!own.ok) return { ok: false, error: own.error, index: own.index }

  const asked = new Set(requested.flatMap((c) => (c.op === 'update_item' ? [c.itemId] : [])))
  const after = own.snapshot

  // Direct mode ("put it on Saturday anyway"): hard rules only, no knock-on moves.
  if (params.direct) {
    const done = finalize(requested, [], [], after, snapshot, ctx, false)
    if (!done.ok) return done
    return { ok: true, status: 'clean', requestedAfter: after, asked, impacted: [], blockedByWindow: false, option: done.option }
  }

  const check = checkAgenda(withParams(snapshot, params), withParams(after, params), asked)
  const blockedByWindow = check.repairs.some((r) => r.to === null && (r.reason === 'homework_window' || (r.reason === 'no_study_day' && snapshot.items.find((i) => i.id === r.itemId)?.kind === 'homework')))

  const last = new Map(check.repairs.map((r) => [r.itemId, r.to]))
  const impacted: Move[] = [...last].map(([itemId, to]) => ({ itemId, to }))

  // Escalation ladder for any days still over their normal session budget.
  const { escalations, remainingFull } = escalateFullDays(check.fullDays, check.after, ctx.locale)

  let done = finalize(requested, impacted, escalations, after, snapshot, ctx, true)
  // A knock-on move that does not fit is parked. That includes one that lands on the request's own day and would put the request itself in breach of a rule.
  for (let guard = 0; !done.ok && guard <= impacted.length; guard++) {
    let move: Move | undefined
    if (done.index >= requested.length && done.index < requested.length + impacted.length) {
      move = impacted[done.index - requested.length]
    } else if (done.index < requested.length) {
      const asked = requested[done.index]
      const date = asked?.op === 'add_item' ? asked.item.date : asked?.op === 'update_item' ? asked.patch.scheduledDate : undefined
      move = date ? impacted.find((m) => m.to === date) : undefined
    }
    if (!move || move.to === null) break
    move.to = null
    done = finalize(requested, impacted, escalations, after, snapshot, ctx, true)
  }
  if (!done.ok) return done
  for (const date of remainingFull) {
    done.option.warnings.push({ code: 'day_too_full', text: { key: 'agenda.warning.day_too_full', params: { date: formatDay(date, ctx.locale) } } })
  }
  const status: AgendaStatus = impacted.some((m) => !m.to && !isVocab(m.itemId, after)) ? 'doesnt_fit' : remainingFull.length ? 'tight' : (impacted.length || escalations.length) ? 'fixed' : 'clean'
  return { ok: true, status, requestedAfter: after, asked, impacted, blockedByWindow, option: done.option }
}

/** The same request on the best day that breaks nothing. Only for a request that puts one task on one day. */
function otherDay(changes: ProposedChange[], snapshot: ScheduleSnapshot, params: ProposeParams, ctx: ProposeContext): ProposedChange[] | null {
  const [change, ...rest] = changes
  if (!change || rest.length) return null
  if (change.op === 'add_item') {
    const i = change.item
    const date = findFirstFreeDate({ kind: i.kind, examId: i.examId, subject: i.subject, topic: i.topicOrSection, language: i.language, minutes: i.estMinutes }, withParams(snapshot, params))
    if (!date || date === i.date) return null
    const body = { ...change, item: { ...i, date } }
    return [{ ...body, summary: summarizeChange(body, snapshot, ctx.locale) }]
  }
  if (change.op === 'update_item' && change.patch.scheduledDate) {
    const item = snapshot.items.find((i) => i.id === change.itemId)
    if (!item) return null
    const extraExclude = [change.patch.scheduledDate, item.scheduledDate]
    const nextParams: ProposeParams = { ...params, excludeDates: [...(params.excludeDates ?? []), ...extraExclude] }
    const date = findFirstFreeDate({ kind: item.kind, examId: item.examId, itemId: item.id, language: item.language, subject: item.subject }, withParams(snapshot, nextParams))
    if (!date) return null
    const body = { ...change, patch: { ...change.patch, scheduledDate: date } }
    return [{ ...body, summary: summarizeChange(body, snapshot, ctx.locale) }]
  }
  return null
}

const optionKey = (changes: ProposedChange[]) => JSON.stringify(changes.map(({ summary: _summary, ...c }) => JSON.stringify(c)).sort())

export function propose(changes: ProposedChange[], snapshot: ScheduleSnapshot, params: ProposeParams, ctx: ProposeContext): ProposeResult {
  const first = build(changes, snapshot, params, ctx)
  if (!first.ok) {
    // Soft rule violation (rest day / student never rule) on a single-task request: try finding another allowed day!
    if ((first.error === 'no_study_day' || first.error === 'student_rule') && !params.direct) {
      const alt = otherDay(changes, snapshot, params, ctx)
      const built = alt ? build(alt, snapshot, params, ctx) : null
      if (built?.ok) {
        return {
          status: 'OPTIONS',
          assessment: { status: built.status },
          options: [{ id: 'a', recommended: true, ...built.option }]
        }
      }
      return {
        status: 'BLOCKED',
        assessment: { status: 'blocked', error: first.error, index: first.index },
        options: [],
        blocked: { reason: { key: `error.${first.error}` } }
      }
    }
    return {
      status: 'BLOCKED',
      assessment: { status: 'invalid', error: first.error, index: first.index },
      options: [],
      blocked: { reason: { key: `error.${first.error}` } }
    }
  }

  if (first.blockedByWindow) {
    return {
      status: 'BLOCKED',
      assessment: { status: 'blocked' },
      options: [],
      blocked: { reason: { key: 'error.homework_window' } }
    }
  }

  const asAsked: Candidate = { option: first.option, status: first.status }
  const found: Candidate[] = [asAsked]

  if (!params.direct && (first.impacted.length || first.option.warnings.length)) {
    const alternative = otherDay(changes, snapshot, params, ctx)
    const built = alternative ? build(alternative, snapshot, params, ctx) : null
    if (built?.ok) found.push({ option: built.option, status: built.status })
  }

  if (!params.direct && first.impacted.length) {
    const replan = findOptions(withParams(first.requestedAfter, params), [], first.asked)
    const order = ['least_change', 'balanced', 'light_days']
    for (const alt of [...replan.options].sort((a, b) => order.indexOf(a.style) - order.indexOf(b.style))) {
      // The solver leaves revision alone; a revision that has to follow a moved test comes from the repairs.
      // Vocab sessions are never moved: only the ones the change displaces are cancelled.
      const revisionIds = new Set(first.requestedAfter.items.filter(isRevisionItem).map((i) => i.id))
      const fromRepairs = (id: number) => revisionIds.has(id) || isVocab(id, first.requestedAfter)
      const moves: Move[] = [
        ...first.impacted.filter((m) => fromRepairs(m.itemId)),
        ...alt.cascade.filter((m) => !fromRepairs(m.itemId)).map((m) => ({ itemId: m.itemId, to: m.to }))
      ]
      const done = finalize(changes, moves, [], first.requestedAfter, snapshot, ctx, true)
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

  // Rank: clean without extended/max first, then extended, then max, then doesnt_fit.
  const rank = (c: Candidate) => {
    if (c.status === 'doesnt_fit') return 3
    if (c.option.impact.usesMax) return 2
    if (c.option.impact.usesExtended) return 1
    return 0
  }
  const sorted = [...unique].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_OPTIONS)
  const best = sorted[0]!
  const status: ProposeStatus = sorted.length === 1 && best.status === 'clean' && best.option.impact.moved === 0 ? 'CONFIRM' : 'OPTIONS'

  return {
    status,
    assessment: { status: best.status },
    options: sorted.map((c, n) => ({ id: 'abc'[n]!, recommended: n === 0, ...c.option }))
  }
}

/** Validates what /api/agenda/schedule is about to write. No override flag. */
export function planSchedule(
  changes: ProposedChange[],
  snapshot: ScheduleSnapshot,
  opts: { subjects?: string[]; direct?: boolean; locale?: string } = {}
): { ok: true; plan: Extract<PlanChangesResult, { ok: true }> } | { ok: false; error: ChangeError; index: number } {
  const plan = planChanges(changes, snapshot, { subjects: opts.subjects, locale: opts.locale, checkRules: !opts.direct, maxChanges: MAX_SCHEDULE_CHANGES })
  if (plan.ok) return { ok: true, plan }
  return { ok: false, index: plan.index, error: plan.error }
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
  const settings = snapshot.settings ?? {}
  return hash(JSON.stringify([
    snapshot.today,
    byId(snapshot.items).map((i) => [i.id, i.scheduledDate, i.subject, i.kind, i.language ?? null, i.topicOrSection, i.status, i.examId, i.estMinutes]),
    byId(snapshot.exams).map((e) => [e.id, e.subject, e.title, e.examDate]),
    [...snapshot.overrides].sort((a, b) => a.date.localeCompare(b.date)).map((o) => [o.date, o.dayType, o.session]),
    byId(snapshot.commitments ?? []).map((c) => [c.id, c.name, c.minutes, c.weekday, c.date]),
    byId(snapshot.rules ?? []).map((r) => [r.id, r.action, r.condition, r.remark]),
    Object.keys(settings).sort().map((k) => [k, settings[k as keyof typeof settings]]),
    snapshot.vocabLanguages ?? []
  ]))
}
