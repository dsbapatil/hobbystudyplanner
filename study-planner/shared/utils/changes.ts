import type {
  DayType,
  EngineConstraints,
  Exam,
  IsoDate,
  ItemCategory,
  ProposedChange,
  ScheduleSnapshot,
  StudyItem
} from '../types/planner'
import { breaksNeverRule } from './agenda'
import { evaluateRules, validateCondition } from './agenda-rules'
import { dateRange } from './dates'
import { defaultNewItemMinutes } from './exam-plan'
import { clampItemMinutes } from './workload'
import { checkPlacement, defaultDayType, defaultSlotsFor, examById, findOverride, type PlacementError } from './rules'

// Pure validation + in-memory application of edits (items, exams, calendar days, subjects).
// Shared by the API routes (/api/agenda/propose + schedule, PATCH item) and the agent's propose_changes tool,
// so the rules cannot drift between "what Levi proposes" and "what the server accepts".

export const MAX_CHANGES = 20
export const MAX_SLOTS_LIMIT = 20
export const MAX_DAY_RANGE = 366

export type ChangeError =
  | PlacementError
  | 'not_found'
  | 'nothing_to_update'
  | 'exam_in_past'
  | 'invalid_range'
  | 'range_too_long'
  | 'nothing_to_change'
  | 'subject_not_found'
  | 'too_many_changes'
  | 'validation'
  | 'invalid_rule'
  | 'student_rule'

/** Planning-rule rejections a student may override. Everything else (not_found, validation, ...) stands. */
export type OverridableError = 'in_past' | 'homework_fixed' | 'category_not_allowed' | 'after_exam_deadline' | 'no_study_day'
const OVERRIDABLE = new Set<string>(['in_past', 'homework_fixed', 'category_not_allowed', 'after_exam_deadline', 'no_study_day'])
export const isOverridable = (code: string): code is OverridableError => OVERRIDABLE.has(code)

/** HTTP status for a stable error code. */
export function errorStatus(code: string): number {
  if (code === 'not_found' || code === 'exam_missing' || code === 'subject_not_found') return 404
  if (code === 'validation' || code === 'too_many_changes' || code === 'nothing_to_update' || code === 'invalid_rule') return 400
  return 409
}

const COLOR_RE = /^#[0-9a-fA-F]{6}$/
const clean = (s: string) => s.trim().replace(/\s+/g, ' ')
const lc = (s: string) => s.trim().toLowerCase()

type Fail = { ok: false; error: ChangeError }
const bad = (error: ChangeError): Fail => ({ ok: false, error })

// ---------- Items ----------

export interface NewItemInput {
  date: IsoDate
  subject: string
  category: ItemCategory
  examId?: number | null
}

function placement(
  input: { category: ItemCategory; examId: number | null; itemId?: number },
  date: IsoDate,
  snapshot: ScheduleSnapshot
): Fail | null {
  const check = checkPlacement(input, date, snapshot)
  return check.ok ? null : bad(check.error!)
}

/**
 * Validates a new item and resolves the subject (exam_prep takes the exam's subject) and examId.
 * With `override`, a planning-rule rejection is returned as `overridden` instead of failing.
 */
export function resolveNewItem(
  input: NewItemInput,
  snapshot: ScheduleSnapshot,
  opts: { override?: boolean } = {}
): { ok: true; subject: string; examId: number | null; overridden?: ChangeError } | Fail {
  const examId = input.category === 'exam_prep' ? (input.examId ?? null) : null
  const exam = examById(examId, snapshot.exams)
  if (input.category === 'exam_prep' && !exam) return bad('exam_missing')
  const subject = exam ? exam.subject : clean(input.subject)
  if (!subject) return bad('validation')
  const fail = placement({ category: input.category, examId }, input.date, snapshot)
  if (fail && opts.override && isOverridable(fail.error)) return { ok: true, subject, examId, overridden: fail.error }
  return fail ?? { ok: true, subject, examId }
}

export interface ItemPatch {
  topicOrSection?: string
  scheduledDate?: IsoDate
  notes?: string
  subject?: string
  category?: ItemCategory
  examId?: number | null
  status?: StudyItem['status']
}

export function isEmptyItemPatch(p: ItemPatch): boolean {
  return Object.values(p).every((v) => v === undefined)
}

/**
 * Applies a patch to an item under the planning rules.
 * - exam_prep needs an existing exam and takes its subject; any other category has no exam.
 * - homework keeps its date.
 * - a changed date, category or exam (or leaving the parked list) re-runs the placement check.
 */
export function resolveItemPatch(
  item: StudyItem,
  patch: ItemPatch,
  snapshot: ScheduleSnapshot,
  opts: { override?: boolean } = {}
): { ok: true; next: StudyItem; overridden?: ChangeError } | Fail {
  let overridden: ChangeError | undefined
  if (isEmptyItemPatch(patch)) return bad('nothing_to_update')

  const category = patch.category ?? item.category
  const date = patch.scheduledDate ?? item.scheduledDate
  const status = patch.status ?? item.status
  const topic = patch.topicOrSection !== undefined ? clean(patch.topicOrSection) : item.topicOrSection
  if (!topic) return bad('validation')

  if (item.category === 'homework' && date !== item.scheduledDate) {
    if (!opts.override) return bad('homework_fixed')
    overridden = 'homework_fixed'
  }

  let examId: number | null = null
  let subject = patch.subject !== undefined ? clean(patch.subject) : item.subject
  if (category === 'exam_prep') {
    examId = patch.examId !== undefined ? patch.examId : item.examId
    const exam = examById(examId, snapshot.exams)
    if (!exam) return bad('exam_missing')
    subject = exam.subject
  }
  if (!subject) return bad('validation')

  const moved = date !== item.scheduledDate
  const reclassified = category !== item.category || examId !== item.examId
  if (status !== 'spillover' && (moved || reclassified || item.status === 'spillover')) {
    // An unchanged past date must not fail with in_past just because the category changed.
    const basis = !moved && item.status !== 'spillover' && date < snapshot.today ? { ...snapshot, today: date } : snapshot
    const fail = placement({ category, examId, itemId: item.id }, date, basis)
    if (fail) {
      if (!opts.override || !isOverridable(fail.error)) return fail
      overridden ??= fail.error
    }
  }

  return {
    ok: true,
    ...(overridden ? { overridden } : {}),
    next: {
      ...item,
      ...(overridden ? { pinned: true } : {}),
      scheduledDate: date,
      subject,
      category,
      topicOrSection: topic,
      status,
      examId,
      notes: patch.notes !== undefined ? patch.notes : item.notes
    }
  }
}

// ---------- Subjects ----------

/** Renames a subject in a list (case-insensitive match). The result has no case-insensitive duplicates. */
export function renameSubjectInList(subjects: string[], from: string, to: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const s of subjects) {
    const name = lc(s) === lc(from) ? clean(to) : s
    if (seen.has(lc(name))) continue
    seen.add(lc(name))
    out.push(name)
  }
  return out
}

// ---------- Changes ----------

export type ChangeStep =
  | { kind: 'insert_item'; item: { date: IsoDate; subject: string; category: ItemCategory; topicOrSection: string; examId: number | null; notes: string; estMinutes: number; pinned?: boolean } }
  | { kind: 'update_item'; item: StudyItem }
  | { kind: 'delete_item'; id: number }
  | { kind: 'update_exam'; exam: Exam; subjectChanged: boolean }
  | { kind: 'delete_exam'; id: number }
  | { kind: 'set_day'; dates: IsoDate[]; dayType?: DayType; maxSlots?: number }
  | { kind: 'rename_subject'; from: string; to: string; subjects?: string[] }
  | { kind: 'add_commitment'; commitment: { name: string; minutes: number; weekday: number | null; date: IsoDate | null } }
  | { kind: 'delete_commitment'; id: number }
  | { kind: 'set_constraints'; constraints: EngineConstraints }
  | { kind: 'add_rule'; rule: { action: 'never' | 'avoid' | 'prefer'; condition: string; remark: string } }
  | { kind: 'delete_rule'; id: number }

export interface PlanContext {
  /** The student's profile subject list, when known (enables the subject_not_found check and the profile rewrite). */
  subjects?: string[]
  /** Indexes of the changes the student explicitly allowed to break a planning rule. */
  override?: ReadonlySet<number>
  /** Also check the student's own `never` rules on the items these changes place (the agenda engine does). */
  checkRules?: boolean
  /** Defaults to MAX_CHANGES. */
  maxChanges?: number
}

export type PlanChangeResult =
  | { ok: true; snapshot: ScheduleSnapshot; step: ChangeStep; subjects?: string[]; overridden?: ChangeError }
  | Fail

/** Validates one change against `snapshot` and returns the snapshot as it looks afterwards. Never mutates the input. */
export function planChange(change: ProposedChange, snapshot: ScheduleSnapshot, ctx: PlanContext = {}, opts: { override?: boolean } = {}): PlanChangeResult {
  switch (change.op) {
    case 'add_item': {
      const r = resolveNewItem(
        { date: change.item.date, subject: change.item.subject, category: change.item.category, examId: change.item.examId },
        snapshot,
        opts
      )
      if (!r.ok) return r
      const topic = clean(change.item.topicOrSection)
      if (!topic) return bad('validation')
      const row = { date: change.item.date, subject: r.subject, category: change.item.category, topicOrSection: topic, examId: r.examId, notes: change.item.notes ?? '', estMinutes: change.item.estMinutes != null ? clampItemMinutes(change.item.estMinutes) : defaultNewItemMinutes(topic, change.item.date, snapshot), ...(r.overridden ? { pinned: true } : {}) }
      const tmpId = Math.min(0, ...snapshot.items.map((i) => i.id)) - 1
      const created: StudyItem = { id: tmpId, scheduledDate: row.date, subject: row.subject, category: row.category, topicOrSection: topic, status: 'pending', examId: row.examId, notes: row.notes, estMinutes: row.estMinutes, ...(r.overridden ? { pinned: true } : {}) }
      return { ok: true, snapshot: { ...snapshot, items: [...snapshot.items, created] }, step: { kind: 'insert_item', item: row }, overridden: r.overridden }
    }

    case 'update_item': {
      const item = snapshot.items.find((i) => i.id === change.itemId)
      if (!item) return bad('not_found')
      const r = resolveItemPatch(item, change.patch, snapshot, opts)
      if (!r.ok) return r
      return {
        ok: true,
        overridden: r.overridden,
        snapshot: { ...snapshot, items: snapshot.items.map((i) => (i.id === item.id ? r.next : i)) },
        step: { kind: 'update_item', item: r.next }
      }
    }

    case 'delete_item': {
      if (!snapshot.items.some((i) => i.id === change.itemId)) return bad('not_found')
      return { ok: true, snapshot: { ...snapshot, items: snapshot.items.filter((i) => i.id !== change.itemId) }, step: { kind: 'delete_item', id: change.itemId } }
    }

    case 'update_exam': {
      const exam = snapshot.exams.find((e) => e.id === change.examId)
      if (!exam) return bad('not_found')
      const p = change.patch
      if (p.title === undefined && p.subject === undefined && p.examDate === undefined && p.color === undefined) return bad('nothing_to_update')
      const title = p.title !== undefined ? clean(p.title) : exam.title
      const subject = p.subject !== undefined ? clean(p.subject) : exam.subject
      if (!title || !subject) return bad('validation')
      if (p.color !== undefined && !COLOR_RE.test(p.color)) return bad('validation')
      const examDate = p.examDate ?? exam.examDate
      if (p.examDate !== undefined && p.examDate !== exam.examDate && p.examDate < snapshot.today) return bad('exam_in_past')
      const next: Exam = { ...exam, title, subject, examDate, color: p.color ?? exam.color }
      const subjectChanged = subject !== exam.subject
      return {
        ok: true,
        snapshot: {
          ...snapshot,
          exams: snapshot.exams.map((e) => (e.id === exam.id ? next : e)),
          items: subjectChanged ? snapshot.items.map((i) => (i.examId === exam.id ? { ...i, subject } : i)) : snapshot.items
        },
        step: { kind: 'update_exam', exam: next, subjectChanged }
      }
    }

    case 'delete_exam': {
      if (!snapshot.exams.some((e) => e.id === change.examId)) return bad('not_found')
      // Unfinished items go with the exam; done ones stay (history/streak) and are detached.
      const items = snapshot.items
        .filter((i) => i.examId !== change.examId || i.status === 'done')
        .map((i) => (i.examId === change.examId ? { ...i, examId: null } : i))
      return { ok: true, snapshot: { ...snapshot, exams: snapshot.exams.filter((e) => e.id !== change.examId), items }, step: { kind: 'delete_exam', id: change.examId } }
    }

    case 'set_day': {
      if (change.dayType === undefined && change.maxSlots === undefined) return bad('nothing_to_update')
      if (change.endDate < change.startDate) return bad('invalid_range')
      const dates = dateRange(change.startDate, change.endDate)
      if (dates.length > MAX_DAY_RANGE) return bad('range_too_long')
      if (change.maxSlots !== undefined && (!Number.isInteger(change.maxSlots) || change.maxSlots < 0 || change.maxSlots > MAX_SLOTS_LIMIT)) return bad('validation')
      const set = new Set(dates)
      const overrides = snapshot.overrides.filter((o) => !set.has(o.date))
      for (const date of dates) {
        const existing = findOverride(date, snapshot.overrides)
        const nextDayType = change.dayType ?? existing?.dayType ?? defaultDayType(date)
        overrides.push({
          date,
          dayType: nextDayType,
          maxSlots: change.maxSlots ?? existing?.maxSlots ?? snapshot.defaultSlots?.[nextDayType] ?? defaultSlotsFor(nextDayType)
        })
      }
      overrides.sort((a, b) => a.date.localeCompare(b.date))
      // A vacation day parks the next-day prep that can no longer happen there (homework stays).
      const items =
        change.dayType === 'vacation'
          ? snapshot.items.map((i) =>
              set.has(i.scheduledDate) && i.status === 'pending' && i.category === 'next_day_prep' && !i.pinned
                ? { ...i, status: 'spillover' as const }
                : i
            )
          : snapshot.items
      return {
        ok: true,
        snapshot: { ...snapshot, overrides, items },
        step: { kind: 'set_day', dates, dayType: change.dayType, maxSlots: change.maxSlots }
      }
    }

    case 'add_commitment': {
      const c = { ...change.commitment, name: clean(change.commitment.name) }
      if (!c.name || (c.weekday == null) === (c.date == null)) return bad('validation')
      if (c.date && c.date < snapshot.today) return bad('in_past')
      const tmpId = Math.min(0, ...(snapshot.commitments ?? []).map((x) => x.id)) - 1
      return {
        ok: true,
        snapshot: { ...snapshot, commitments: [...(snapshot.commitments ?? []), { id: tmpId, ...c }] },
        step: { kind: 'add_commitment', commitment: c }
      }
    }

    case 'delete_commitment': {
      const rest = (snapshot.commitments ?? []).filter((c) => c.id !== change.commitmentId)
      if (rest.length === (snapshot.commitments ?? []).length) return bad('not_found')
      return { ok: true, snapshot: { ...snapshot, commitments: rest }, step: { kind: 'delete_commitment', id: change.commitmentId } }
    }

    case 'set_constraints': {
      const constraints = Object.fromEntries(Object.entries(change.constraints).filter(([, v]) => v !== undefined)) as EngineConstraints
      if (Object.keys(constraints).length === 0) return bad('nothing_to_update')
      return { ok: true, snapshot: { ...snapshot, defaultSlots: { ...snapshot.defaultSlots, ...constraints } }, step: { kind: 'set_constraints', constraints } }
    }

    case 'set_rule': {
      const rule = { action: change.action, condition: change.condition.trim(), remark: clean(change.remark) }
      if (!rule.remark) return bad('validation')
      if (!validateCondition(rule.condition).ok) return bad('invalid_rule')
      const tmpId = Math.min(0, ...(snapshot.rules ?? []).map((x) => x.id)) - 1
      return { ok: true, snapshot: { ...snapshot, rules: [...(snapshot.rules ?? []), { id: tmpId, ...rule }] }, step: { kind: 'add_rule', rule } }
    }

    case 'remove_rule': {
      const rest = (snapshot.rules ?? []).filter((r) => r.id !== change.ruleId)
      if (rest.length === (snapshot.rules ?? []).length) return bad('not_found')
      return { ok: true, snapshot: { ...snapshot, rules: rest }, step: { kind: 'delete_rule', id: change.ruleId } }
    }

    case 'rename_subject': {
      const from = clean(change.from)
      const to = clean(change.to)
      if (!from || !to) return bad('validation')
      if (from === to) return bad('nothing_to_change')
      if (ctx.subjects) {
        const known =
          ctx.subjects.some((s) => lc(s) === lc(from)) ||
          snapshot.exams.some((e) => lc(e.subject) === lc(from)) ||
          snapshot.items.some((i) => lc(i.subject) === lc(from))
        if (!known) return bad('subject_not_found')
      }
      const subjects = ctx.subjects ? renameSubjectInList(ctx.subjects, from, to) : undefined
      return {
        ok: true,
        snapshot: {
          ...snapshot,
          exams: snapshot.exams.map((e) => (lc(e.subject) === lc(from) ? { ...e, subject: to } : e)),
          items: snapshot.items.map((i) => (lc(i.subject) === lc(from) ? { ...i, subject: to } : i))
        },
        step: { kind: 'rename_subject', from, to, subjects },
        subjects
      }
    }
  }
}

/**
 * Homework is fixed to its day. resolveItemPatch blocks a direct move; this blocks the same move spread over
 * several changes: delete + re-add on another day, or change the category first and move it afterwards.
 * Returns the index of the offending change, or -1. Indexes in `allowed` (overridden) do not count.
 */
function homeworkMoveIndex(changes: ProposedChange[], before: ScheduleSnapshot, after: ScheduleSnapshot, allowed: ReadonlySet<number>): number {
  for (const hw of before.items) {
    if (hw.category !== 'homework' || hw.status === 'done') continue
    const now = after.items.find((i) => i.id === hw.id)
    if (now && now.scheduledDate !== hw.scheduledDate) {
      const at = changes.findIndex((c, n) => !allowed.has(n) && c.op === 'update_item' && c.itemId === hw.id && c.patch.scheduledDate !== undefined)
      if (at >= 0) return at
    }
    if (now?.category === 'homework') continue
    // Deleted or no longer homework: the same subject's homework may not reappear on another day.
    const readd = changes.findIndex((c, n) => !allowed.has(n) && c.op === 'add_item' && c.item.category === 'homework' && lc(c.item.subject) === lc(hw.subject) && c.item.date !== hw.scheduledDate)
    if (readd >= 0) return readd
  }
  return -1
}

/** A planning rule that a change breaks (only reported for overridden changes, or with `checkRules`). */
export interface RuleViolation {
  index: number
  error: OverridableError | 'student_rule'
  /** The item the change places (negative for a new item). */
  itemId: number
  /** `student_rule`: the remarks of the rules that match. */
  remarks?: string[]
}

export type PlanChangesResult =
  | { ok: true; steps: ChangeStep[]; snapshot: ScheduleSnapshot; subjects?: string[]; violations: RuleViolation[] }
  | { ok: false; index: number; error: ChangeError }

/**
 * Validates every change in order, each against the snapshot left by the previous ones.
 * Changes listed in `ctx.override` may break planning rules; the items they place are pinned.
 * With `ctx.checkRules`, a student `never` rule that rules out a placed item (judged on the end result) fails
 * with `student_rule`, unless that change is overridden.
 */
export function planChanges(changes: ProposedChange[], snapshot: ScheduleSnapshot, ctx: PlanContext = {}): PlanChangesResult {
  const max = ctx.maxChanges ?? MAX_CHANGES
  if (changes.length > max) return { ok: false, index: max, error: 'too_many_changes' }
  const override = ctx.override ?? new Set<number>()
  let current = snapshot
  let subjects = ctx.subjects
  const steps: ChangeStep[] = []
  const violations: RuleViolation[] = []
  /** item id -> index of the last change that put it on a day. */
  const placed = new Map<number, number>()
  for (let index = 0; index < changes.length; index++) {
    const change = changes[index]!
    const before = current
    const r = planChange(change, current, { subjects }, { override: override.has(index) })
    if (!r.ok) return { ok: false, index, error: r.error }
    current = r.snapshot
    if (r.subjects) subjects = r.subjects
    steps.push(r.step)
    let itemId: number | null = null
    if (change.op === 'add_item') itemId = current.items.at(-1)!.id
    else if (change.op === 'update_item') {
      const p = change.patch
      const was = before.items.find((i) => i.id === change.itemId)!
      const now = current.items.find((i) => i.id === change.itemId)!
      if (now.scheduledDate !== was.scheduledDate || now.category !== was.category || now.examId !== was.examId || (was.status === 'spillover' && p.status === 'pending')) itemId = change.itemId
      // Renaming can make a task match a rule about that subject or topic. One that already broke a rule is not judged again.
      else if (ctx.checkRules && (now.subject !== was.subject || now.topicOrSection !== was.topicOrSection) && !breaksNeverRule(was, before)) itemId = change.itemId
    }
    if (itemId != null) placed.set(itemId, index)
    if (r.overridden && isOverridable(r.overridden)) violations.push({ index, error: r.overridden, itemId: itemId ?? (change as { itemId: number }).itemId })
  }
  for (;;) {
    const moved = homeworkMoveIndex(changes, snapshot, current, new Set(violations.filter((v) => v.error === 'homework_fixed').map((v) => v.index)))
    if (moved < 0) break
    if (!override.has(moved)) return { ok: false, index: moved, error: 'homework_fixed' }
    const step = steps[moved]!
    const id = step.kind === 'update_item' ? step.item.id : [...placed].find(([, n]) => n === moved)?.[0]
    violations.push({ index: moved, error: 'homework_fixed', itemId: id ?? 0 })
  }
  if (ctx.checkRules || override.size) {
    for (const [itemId, index] of placed) {
      const item = current.items.find((i) => i.id === itemId)
      // Homework's day is set by school, so the student's own rules have no say in it (like the rest-day rule).
      if (!item || item.status !== 'pending' || item.category === 'homework' || !breaksNeverRule(item, current)) continue
      if (!override.has(index)) {
        if (ctx.checkRules) return { ok: false, index, error: 'student_rule' }
        continue
      }
      const task = { id: item.id, subject: item.subject, topic: item.topicOrSection, category: item.category, minutes: item.estMinutes, date: item.scheduledDate, examId: item.examId }
      const remarks = evaluateRules(task, item.scheduledDate, current, current.rules ?? []).never.map((x) => x.remark)
      violations.push({ index, error: 'student_rule', itemId, remarks })
    }
  }
  // An overridden item is pinned, both in the resulting agenda and in what gets written.
  const pin = new Set(violations.map((v) => v.itemId))
  if (pin.size) {
    current = { ...current, items: current.items.map((i) => (pin.has(i.id) ? { ...i, pinned: true } : i)) }
    for (const v of violations) {
      const step = steps[v.index]!
      if (step.kind === 'insert_item') step.item.pinned = true
    }
    steps.forEach((step, n) => {
      if (step.kind === 'update_item' && pin.has(step.item.id)) steps[n] = { kind: 'update_item', item: { ...step.item, pinned: true } }
    })
  }
  return { ok: true, steps, snapshot: current, subjects, violations }
}

export type ValidateChangesResult = { ok: true } | { ok: false; index: number; error: ChangeError }

export function validateChanges(changes: ProposedChange[], snapshot: ScheduleSnapshot, ctx: PlanContext = {}): ValidateChangesResult {
  const r = planChanges(changes, snapshot, ctx)
  return r.ok ? { ok: true } : { ok: false, index: r.index, error: r.error }
}
