import type {
  DayType,
  Exam,
  IsoDate,
  ItemCategory,
  ProposedChange,
  ScheduleSnapshot,
  StudyItem
} from '../types/planner'
import { dateRange } from './dates'
import { DEFAULT_ITEM_MINUTES } from './workload'
import { checkPlacement,DAILY_SLOT_CAP, defaultDayType, examById, findOverride, type PlacementError } from './rules'

// Pure validation + in-memory application of edits (items, exams, calendar days, subjects).
// Shared by the API routes (PATCH item, POST item, /api/changes/apply) and the agent's propose_changes tool,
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

/** HTTP status for a stable error code. */
export function errorStatus(code: string): number {
  if (code === 'not_found' || code === 'exam_missing' || code === 'subject_not_found') return 404
  if (code === 'validation' || code === 'too_many_changes' || code === 'nothing_to_update') return 400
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

export interface ResolveOpts {
  /** Explicit student choice for exam_prep on a full day (UI-only; the agent never sets it). */
  overrideCap?: boolean
}

function placement(
  input: { category: ItemCategory; examId: number | null; itemId?: number },
  date: IsoDate,
  snapshot: ScheduleSnapshot,
  opts: ResolveOpts
): Fail | null {
  const check = checkPlacement(input, date, snapshot)
  const capOverride = !check.ok && check.error === 'day_full' && input.category === 'exam_prep' && opts.overrideCap === true
  return !check.ok && !capOverride ? bad(check.error!) : null
}

/** Validates a new item and resolves the subject (exam_prep takes the exam's subject) and examId. */
export function resolveNewItem(
  input: NewItemInput,
  snapshot: ScheduleSnapshot,
  opts: ResolveOpts = {}
): { ok: true; subject: string; examId: number | null } | Fail {
  const examId = input.category === 'exam_prep' ? (input.examId ?? null) : null
  const exam = examById(examId, snapshot.exams)
  if (input.category === 'exam_prep' && !exam) return bad('exam_missing')
  const subject = exam ? exam.subject : clean(input.subject)
  if (!subject) return bad('validation')
  const fail = placement({ category: input.category, examId }, input.date, snapshot, opts)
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
  opts: ResolveOpts = {}
): { ok: true; next: StudyItem } | Fail {
  if (isEmptyItemPatch(patch)) return bad('nothing_to_update')

  const category = patch.category ?? item.category
  const date = patch.scheduledDate ?? item.scheduledDate
  const status = patch.status ?? item.status
  const topic = patch.topicOrSection !== undefined ? clean(patch.topicOrSection) : item.topicOrSection
  if (!topic) return bad('validation')

  if (item.category === 'homework' && date !== item.scheduledDate) return bad('homework_fixed')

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
    const fail = placement({ category, examId, itemId: item.id }, date, basis, opts)
    if (fail) return fail
  }

  return {
    ok: true,
    next: {
      ...item,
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
  | { kind: 'insert_item'; item: { date: IsoDate; subject: string; category: ItemCategory; topicOrSection: string; examId: number | null; notes: string; estMinutes: number } }
  | { kind: 'update_item'; item: StudyItem }
  | { kind: 'delete_item'; id: number }
  | { kind: 'update_exam'; exam: Exam; subjectChanged: boolean }
  | { kind: 'delete_exam'; id: number }
  | { kind: 'set_day'; dates: IsoDate[]; dayType?: DayType; maxSlots?: number }
  | { kind: 'rename_subject'; from: string; to: string; subjects?: string[] }

export interface PlanContext {
  /** The student's profile subject list, when known (enables the subject_not_found check and the profile rewrite). */
  subjects?: string[]
}

export type PlanChangeResult = { ok: true; snapshot: ScheduleSnapshot; step: ChangeStep; subjects?: string[] } | Fail

/** Validates one change against `snapshot` and returns the snapshot as it looks afterwards. Never mutates the input. */
export function planChange(change: ProposedChange, snapshot: ScheduleSnapshot, ctx: PlanContext = {}): PlanChangeResult {
  switch (change.op) {
    case 'add_item': {
      const r = resolveNewItem(
        { date: change.item.date, subject: change.item.subject, category: change.item.category, examId: change.item.examId },
        snapshot
      )
      if (!r.ok) return r
      const topic = clean(change.item.topicOrSection)
      if (!topic) return bad('validation')
      const row = { date: change.item.date, subject: r.subject, category: change.item.category, topicOrSection: topic, examId: r.examId, notes: change.item.notes ?? '', estMinutes: change.item.estMinutes ?? DEFAULT_ITEM_MINUTES }
      const tmpId = Math.min(0, ...snapshot.items.map((i) => i.id)) - 1
      const created: StudyItem = { id: tmpId, scheduledDate: row.date, subject: row.subject, category: row.category, topicOrSection: topic, status: 'pending', examId: row.examId, notes: row.notes, estMinutes: row.estMinutes }
      return { ok: true, snapshot: { ...snapshot, items: [...snapshot.items, created] }, step: { kind: 'insert_item', item: row } }
    }

    case 'update_item': {
      const item = snapshot.items.find((i) => i.id === change.itemId)
      if (!item) return bad('not_found')
      const r = resolveItemPatch(item, change.patch, snapshot)
      if (!r.ok) return r
      return {
        ok: true,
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
          maxSlots: change.maxSlots ?? existing?.maxSlots ?? snapshot.defaultSlots?.[nextDayType] ?? DAILY_SLOT_CAP
        })
      }
      overrides.sort((a, b) => a.date.localeCompare(b.date))
      // A vacation day parks the homework and prep that can no longer happen there.
      const items =
        change.dayType === 'vacation'
          ? snapshot.items.map((i) =>
              set.has(i.scheduledDate) && i.status === 'pending' && (i.category === 'homework' || i.category === 'next_day_prep')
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

export type PlanChangesResult =
  | { ok: true; steps: ChangeStep[]; snapshot: ScheduleSnapshot; subjects?: string[] }
  | { ok: false; index: number; error: ChangeError }

/** Validates every change in order, each against the snapshot left by the previous ones. */
export function planChanges(changes: ProposedChange[], snapshot: ScheduleSnapshot, ctx: PlanContext = {}): PlanChangesResult {
  if (changes.length > MAX_CHANGES) return { ok: false, index: MAX_CHANGES, error: 'too_many_changes' }
  let current = snapshot
  let subjects = ctx.subjects
  const steps: ChangeStep[] = []
  for (let index = 0; index < changes.length; index++) {
    const r = planChange(changes[index]!, current, { subjects })
    if (!r.ok) return { ok: false, index, error: r.error }
    current = r.snapshot
    if (r.subjects) subjects = r.subjects
    steps.push(r.step)
  }
  return { ok: true, steps, snapshot: current, subjects }
}

export type ValidateChangesResult = { ok: true } | { ok: false; index: number; error: ChangeError }

export function validateChanges(changes: ProposedChange[], snapshot: ScheduleSnapshot, ctx: PlanContext = {}): ValidateChangesResult {
  const r = planChanges(changes, snapshot, ctx)
  return r.ok ? { ok: true } : { ok: false, index: r.index, error: r.error }
}
