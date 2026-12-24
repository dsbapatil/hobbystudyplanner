import type {
  DayType,
  EngineConstraints,
  Exam,
  IsoDate,
  ProposedChange,
  ScheduleSnapshot,
  StudyItem,
  StudySession,
  TaskKind
} from '../types/planner'
import { breaksNeverRule } from './agenda'
import { validateCondition } from './agenda-rules'
import { dateRange } from './dates'
import { distributeTopics, planWithRevision } from './exam-plan'
import { appendToNote, MAX_NOTE_CHARS, noteOf, noteToText, noteTooLong } from './notes'
import { colorForSubject } from './palette'
import { clampItemMinutes, defaultMinutesForKind, isRevisionName, isVocabPracticeName } from './workload'
import { checkPlacement, defaultDayType, examById, findOverride, isNoStudyDay, type PlacementError } from './rules'

// Pure validation + in-memory application of edits (tasks, exams, calendar days, subjects, rules).
// Hard rules are always enforced and never overridable. Soft rules (rest day, student `never` rules) are
// checked only when `checkRules: true` (the engine path). Granular edits skip soft rules (02-services.md).

export const MAX_CHANGES = 20
export const MAX_DAY_RANGE = 366

export type ChangeError =
  | PlacementError
  | 'not_found'
  | 'nothing_to_update'
  | 'exam_in_past'
  | 'exam_no_room'
  | 'invalid_range'
  | 'range_too_long'
  | 'nothing_to_change'
  | 'subject_not_found'
  | 'too_many_changes'
  | 'validation'
  | 'note_too_long'
  | 'invalid_rule'
  | 'student_rule'
  | 'no_study_day'
  | 'rest_day_homework'

/** HTTP status for a stable error code. */
export function errorStatus(code: string): number {
  if (code === 'not_found' || code === 'exam_missing' || code === 'subject_not_found') return 404
  if (code === 'validation' || code === 'too_many_changes' || code === 'nothing_to_update' || code === 'invalid_rule' || code === 'note_too_long') return 400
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
  kind: TaskKind
  examId?: number | null
  language?: string | null
  minutes?: number
}

function placement(
  input: { kind: TaskKind; examId: number | null; itemId?: number; language?: string | null; subject?: string; minutes?: number },
  date: IsoDate,
  snapshot: ScheduleSnapshot
): Fail | null {
  const check = checkPlacement(input, date, snapshot)
  return check.ok ? null : bad(check.error!)
}

/**
 * Validates a new task against the hard rules and resolves its subject, examId, and language.
 */
export function resolveNewItem(
  input: NewItemInput,
  snapshot: ScheduleSnapshot
): { ok: true; subject: string; examId: number | null; language: string | null } | Fail {
  const needsExam = input.kind === 'exam_prep' || input.kind === 'revision'
  const examId = needsExam ? (input.examId ?? null) : null
  const exam = examById(examId, snapshot.exams)
  if (needsExam && !exam) return bad('exam_missing')
  const language = input.kind === 'vocab' ? clean(input.language ?? input.subject) || null : null
  const subject = exam ? exam.subject : (language ?? clean(input.subject))
  if (!subject) return bad('validation')
  const fail = placement({ kind: input.kind, examId, language, subject, minutes: input.minutes }, input.date, snapshot)
  return fail ?? { ok: true, subject, examId, language }
}

export interface ItemPatch {
  topicOrSection?: string
  scheduledDate?: IsoDate
  description?: string
  notes?: string
  /** Plain text to add at the end of the note, which may live on the topic. */
  addNote?: string
  subject?: string
  kind?: TaskKind
  language?: string | null
  examId?: number | null
  status?: StudyItem['status']
}

export function isEmptyItemPatch(p: ItemPatch): boolean {
  return Object.values(p).every((v) => v === undefined)
}

/**
 * Applies a patch to a task under the hard rules.
 * - exam_prep and revision require an existing exam and take its subject.
 * - homework moves only inside its window.
 * - a changed date, kind, language or exam (or planning a spillover task again) re-runs the hard placement check.
 */
export function resolveItemPatch(
  item: StudyItem,
  patch: ItemPatch,
  snapshot: ScheduleSnapshot
): { ok: true; next: StudyItem } | Fail {
  if (isEmptyItemPatch(patch)) return bad('nothing_to_update')

  const kind = patch.kind ?? item.kind
  const date = patch.scheduledDate ?? item.scheduledDate
  const status = patch.status ?? item.status
  const topic = patch.topicOrSection !== undefined ? clean(patch.topicOrSection) : item.topicOrSection
  if (!topic) return bad('validation')
  const notes = patch.addNote !== undefined ? appendToNote(patch.notes ?? noteOf(item, snapshot.topics), patch.addNote) : patch.notes ?? item.notes
  if (patch.addNote !== undefined && noteTooLong(notes)) return bad('note_too_long')

  const needsExam = kind === 'exam_prep' || kind === 'revision'
  let examId: number | null = null
  let subject = patch.subject !== undefined ? clean(patch.subject) : item.subject
  if (needsExam) {
    examId = patch.examId !== undefined ? patch.examId : item.examId
    const exam = examById(examId, snapshot.exams)
    if (!exam) return bad('exam_missing')
    subject = exam.subject
  }
  const language = kind === 'vocab'
    ? (patch.language !== undefined ? (patch.language ? clean(patch.language) : null) : (item.language ?? (subject || null)))
    : null
  if (!subject) return bad('validation')

  const moved = date !== item.scheduledDate
  const reclassified = kind !== item.kind || examId !== item.examId || language !== (item.language ?? null)
  if (status !== 'spillover' && (moved || reclassified || (item.status === 'spillover' && status === 'pending'))) {
    const basis = !moved && item.status !== 'spillover' && date < snapshot.today ? { ...snapshot, today: date } : snapshot
    const fail = placement({ kind, examId, itemId: item.id, language, subject, minutes: item.estMinutes }, date, basis)
    if (fail) return fail
  }

  return {
    ok: true,
    next: {
      ...item,
      scheduledDate: date,
      subject,
      kind,
      language,
      topicOrSection: topic,
      status,
      examId,
      description: patch.description !== undefined ? patch.description : (item.description ?? ''),
      notes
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

/** The lasting note of a topic, changed together with one of its tasks. */
export interface TopicNote {
  topicId: number
  note: string
}

const withTopicNote = (snapshot: ScheduleSnapshot, tn: TopicNote | undefined): ScheduleSnapshot =>
  tn ? { ...snapshot, topics: snapshot.topics?.map((t) => (t.id === tn.topicId ? { ...t, studyNote: tn.note } : t)) } : snapshot

export type ChangeStep =
  | { kind: 'insert_item'; item: { date: IsoDate; subject: string; kind: TaskKind; language: string | null; topicOrSection: string; examId: number | null; description: string; notes: string; estMinutes: number }; topicNote?: TopicNote }
  | { kind: 'update_item'; item: StudyItem; topicNote?: TopicNote }
  | { kind: 'delete_item'; id: number }
  | { kind: 'insert_exam'; exam: { subject: string; title: string; examDate: IsoDate; color: string }; items: Array<{ date: IsoDate; kind: TaskKind; topicOrSection: string; estMinutes: number }> }
  | { kind: 'update_exam'; exam: Exam; subjectChanged: boolean }
  | { kind: 'set_exam_scope'; examId: number; subject: string; items: Array<{ date: IsoDate; kind: TaskKind; topicOrSection: string; estMinutes: number }> }
  | { kind: 'delete_exam'; id: number }
  | { kind: 'set_day'; dates: IsoDate[]; dayType?: DayType; session?: StudySession; remark?: string }
  | { kind: 'rename_subject'; from: string; to: string; subjects?: string[] }
  | { kind: 'add_commitment'; commitment: { name: string; minutes: number; weekday: number | null; date: IsoDate | null } }
  | { kind: 'delete_commitment'; id: number }
  | { kind: 'set_constraints'; constraints: EngineConstraints }
  | { kind: 'add_rule'; rule: { action: 'never' | 'avoid' | 'prefer'; condition: string; remark: string } }
  | { kind: 'delete_rule'; id: number }

export interface PlanContext {
  /** The student's profile subject list, when known. */
  subjects?: string[]
  /** Also check soft engine rules (rest days and student `never` rules) on placed items. */
  checkRules?: boolean
  /** Defaults to MAX_CHANGES. */
  maxChanges?: number
  /** Language of generated task names such as the revision session. Default 'en'. */
  locale?: string
}

export type PlanChangeResult =
  | { ok: true; snapshot: ScheduleSnapshot; step: ChangeStep; subjects?: string[] }
  | Fail

/** Validates one change against `snapshot` and returns the snapshot as it looks afterwards. Never mutates the input. */
export function planChange(change: ProposedChange, snapshot: ScheduleSnapshot, ctx: PlanContext = {}): PlanChangeResult {
  switch (change.op) {
    case 'add_item': {
      const estMinutes = change.item.estMinutes != null
        ? clampItemMinutes(change.item.estMinutes)
        : defaultMinutesForKind(change.item.kind, snapshot.settings)
      const r = resolveNewItem(
        { date: change.item.date, subject: change.item.subject, kind: change.item.kind, examId: change.item.examId, language: change.item.language, minutes: estMinutes },
        snapshot
      )
      if (!r.ok) return r
      const topic = clean(change.item.topicOrSection)
      if (!topic) return bad('validation')
      const row = {
        date: change.item.date,
        subject: r.subject,
        kind: change.item.kind,
        language: r.language,
        topicOrSection: topic,
        examId: r.examId,
        description: change.item.description ?? '',
        notes: change.item.notes ?? '',
        estMinutes
      }
      // The topic may already have a note: that is the one the student sees, so the new text goes there.
      const known = row.notes.trim() && row.kind !== 'revision'
        ? snapshot.topics?.find((t) => lc(t.subject) === lc(row.subject) && lc(t.name) === lc(topic) && t.studyNote.trim())
        : undefined
      const topicNote = known ? { topicId: known.id, note: appendToNote(known.studyNote, noteToText(row.notes)) } : undefined
      if (topicNote && topicNote.note.length > MAX_NOTE_CHARS) return bad('note_too_long')
      const tmpId = Math.min(0, ...snapshot.items.map((i) => i.id)) - 1
      const created: StudyItem = {
        id: tmpId,
        scheduledDate: row.date,
        subject: row.subject,
        kind: row.kind,
        language: row.language,
        topicOrSection: topic,
        status: 'pending',
        examId: row.examId,
        description: row.description,
        notes: known ? '' : row.notes,
        estMinutes: row.estMinutes
      }
      return {
        ok: true,
        snapshot: withTopicNote({ ...snapshot, items: [...snapshot.items, created] }, topicNote),
        step: { kind: 'insert_item', item: topicNote ? { ...row, notes: '' } : row, ...(topicNote ? { topicNote } : {}) }
      }
    }

    case 'update_item': {
      const item = snapshot.items.find((i) => i.id === change.itemId)
      if (!item) return bad('not_found')
      const r = resolveItemPatch(item, change.patch, snapshot)
      if (!r.ok) return r
      // On a linked topic the text goes to the topic only: a copy on the task would come back after the student clears the note.
      // (When the task is renamed too, the sync takes the topic's note along.)
      const topicNote = change.patch.addNote !== undefined && item.topicId != null ? { topicId: item.topicId, note: r.next.notes } : undefined
      const next = topicNote ? { ...r.next, notes: item.notes } : r.next
      return {
        ok: true,
        snapshot: withTopicNote({ ...snapshot, items: snapshot.items.map((i) => (i.id === item.id ? next : i)) }, topicNote),
        step: { kind: 'update_item', item: next, ...(topicNote ? { topicNote } : {}) }
      }
    }

    case 'delete_item': {
      if (!snapshot.items.some((i) => i.id === change.itemId)) return bad('not_found')
      return { ok: true, snapshot: { ...snapshot, items: snapshot.items.filter((i) => i.id !== change.itemId) }, step: { kind: 'delete_item', id: change.itemId } }
    }

    case 'add_exam': {
      const e = change.exam
      const subject = clean(e.subject)
      const title = clean(e.title)
      if (!subject || !title) return bad('validation')
      if (e.color !== undefined && !COLOR_RE.test(e.color)) return bad('validation')
      if (e.examDate <= snapshot.today) return bad('exam_in_past')
      const topics = [...new Set(e.topics.map(clean).filter(Boolean))]
      const draft = planWithRevision(topics, { subject, title, examDate: e.examDate }, snapshot, ctx.locale ?? 'en')
      // Code assigns every date. When a topic finds no day before the test the exam is not added half-way.
      if (draft.items.some((i) => !i.scheduledDate || isNoStudyDay(i.scheduledDate, snapshot))) return bad('exam_no_room')
      const color = e.color ?? colorForSubject(subject)
      const examId = Math.min(0, ...snapshot.exams.map((x) => x.id)) - 1
      const firstItemId = Math.min(0, ...snapshot.items.map((i) => i.id)) - 1
      const rows = draft.items.map((i) => ({
        date: i.scheduledDate!,
        kind: (isRevisionName(i.topicOrSection) ? 'revision' : 'exam_prep') as TaskKind,
        topicOrSection: i.topicOrSection,
        estMinutes: clampItemMinutes(i.estMinutes ?? defaultMinutesForKind('exam_prep', snapshot.settings))
      }))
      const created: StudyItem[] = rows.map((r, k) => ({
        id: firstItemId - k,
        scheduledDate: r.date,
        subject,
        kind: r.kind,
        topicOrSection: r.topicOrSection,
        status: 'pending',
        examId,
        description: '',
        notes: '',
        estMinutes: r.estMinutes
      }))
      return {
        ok: true,
        snapshot: { ...snapshot, exams: [...snapshot.exams, { id: examId, subject, title, examDate: e.examDate, color }], items: [...snapshot.items, ...created] },
        step: { kind: 'insert_exam', exam: { subject, title, examDate: e.examDate, color }, items: rows }
      }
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

    case 'set_exam_scope': {
      const exam = snapshot.exams.find((e) => e.id === change.examId)
      if (!exam) return bad('not_found')
      if (exam.examDate <= snapshot.today) return bad('exam_in_past')
      const doneNames = new Set(
        snapshot.items
          .filter((i) => i.examId === exam.id && i.kind === 'exam_prep' && i.status === 'done')
          .map((i) => lc(i.topicOrSection))
      )
      const seen = new Set<string>()
      const topics: string[] = []
      for (const raw of change.topics) {
        const name = clean(raw)
        if (!name) continue
        const key = lc(name)
        if (doneNames.has(key) || seen.has(key) || isVocabPracticeName(name)) continue
        seen.add(key)
        topics.push(name)
      }
      // Vocab practice is planned by the app and not in the topic list, so it stays.
      const remainingItems = snapshot.items.filter(
        (i) => !(i.examId === exam.id && i.kind === 'exam_prep' && i.status !== 'done' && !isVocabPracticeName(i.topicOrSection))
      )
      const base: ScheduleSnapshot = { ...snapshot, items: remainingItems }
      const rows: Array<{ date: IsoDate; kind: TaskKind; topicOrSection: string; estMinutes: number }> = []
      if (topics.length > 0) {
        const draft = distributeTopics(topics, { subject: exam.subject, title: exam.title, examDate: exam.examDate }, base)
        if (draft.items.some((i) => !i.scheduledDate || isNoStudyDay(i.scheduledDate, base))) return bad('exam_no_room')
        for (const i of draft.items) {
          rows.push({
            date: i.scheduledDate!,
            kind: 'exam_prep',
            topicOrSection: i.topicOrSection,
            estMinutes: clampItemMinutes(i.estMinutes ?? defaultMinutesForKind('exam_prep', snapshot.settings))
          })
        }
      }
      const firstItemId = Math.min(0, ...remainingItems.map((i) => i.id)) - 1
      const created: StudyItem[] = rows.map((r, k) => ({
        id: firstItemId - k,
        scheduledDate: r.date,
        subject: exam.subject,
        kind: r.kind,
        topicOrSection: r.topicOrSection,
        status: 'pending',
        examId: exam.id,
        description: '',
        notes: '',
        estMinutes: r.estMinutes
      }))
      return {
        ok: true,
        snapshot: { ...snapshot, items: [...remainingItems, ...created] },
        step: { kind: 'set_exam_scope', examId: exam.id, subject: exam.subject, items: rows }
      }
    }

    case 'delete_exam': {
      if (!snapshot.exams.some((e) => e.id === change.examId)) return bad('not_found')
      const items = snapshot.items
        .filter((i) => i.examId !== change.examId || i.status === 'done')
        .map((i) => (i.examId === change.examId ? { ...i, examId: null } : i))
      return { ok: true, snapshot: { ...snapshot, exams: snapshot.exams.filter((e) => e.id !== change.examId), items }, step: { kind: 'delete_exam', id: change.examId } }
    }

    case 'set_day': {
      if (change.dayType === undefined && change.session === undefined && change.remark === undefined) return bad('nothing_to_update')
      if (change.endDate < change.startDate) return bad('invalid_range')
      const dates = dateRange(change.startDate, change.endDate)
      if (dates.length > MAX_DAY_RANGE) return bad('range_too_long')
      const set = new Set(dates)
      // Only the student can decide about homework: it has to be done or removed before the day becomes a rest day.
      if (change.dayType === 'rest' && snapshot.items.some((i) => i.kind === 'homework' && i.status === 'pending' && i.scheduledDate >= snapshot.today && set.has(i.scheduledDate))) {
        return bad('rest_day_homework')
      }
      const overrides = snapshot.overrides.filter((o) => !set.has(o.date))
      for (const date of dates) {
        const existing = findOverride(date, snapshot.overrides)
        const nextDayType = change.dayType ?? existing?.dayType ?? defaultDayType(date)
        const nextSession: StudySession = nextDayType === 'rest' ? 'normal' : (change.session ?? existing?.session ?? 'normal')
        const nextRemark = change.remark !== undefined ? change.remark : existing?.remark
        overrides.push({
          date,
          dayType: nextDayType,
          session: nextSession,
          ...(nextRemark ? { remark: nextRemark } : {})
        })
      }
      overrides.sort((a, b) => a.date.localeCompare(b.date))
      return {
        ok: true,
        snapshot: { ...snapshot, overrides },
        step: { kind: 'set_day', dates, dayType: change.dayType, session: change.session, remark: change.remark }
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
      return { ok: true, snapshot: { ...snapshot, settings: { ...snapshot.settings, ...constraints } }, step: { kind: 'set_constraints', constraints } }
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

export type PlanChangesResult =
  | { ok: true; steps: ChangeStep[]; snapshot: ScheduleSnapshot; subjects?: string[] }
  | { ok: false; index: number; error: ChangeError }

/**
 * Validates every change in order, each against the snapshot left by the previous ones.
 * Hard rules always hold. With `ctx.checkRules`, rest days and student `never` rules are also enforced.
 */
export function planChanges(changes: ProposedChange[], snapshot: ScheduleSnapshot, ctx: PlanContext = {}): PlanChangesResult {
  const max = ctx.maxChanges ?? MAX_CHANGES
  if (changes.length > max) return { ok: false, index: max, error: 'too_many_changes' }
  let current = snapshot
  let subjects = ctx.subjects
  const steps: ChangeStep[] = []
  const placed = new Map<number, number>()
  for (let index = 0; index < changes.length; index++) {
    const change = changes[index]!
    const before = current
    const r = planChange(change, current, { subjects, locale: ctx.locale })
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
      if (now.scheduledDate !== was.scheduledDate || now.kind !== was.kind || now.examId !== was.examId || (was.status === 'spillover' && p.status === 'pending')) itemId = change.itemId
      else if (ctx.checkRules && (now.subject !== was.subject || now.topicOrSection !== was.topicOrSection) && !breaksNeverRule(was, before)) itemId = change.itemId
    }
    if (itemId != null) placed.set(itemId, index)
  }
  if (ctx.checkRules) {
    for (const [itemId, index] of placed) {
      const item = current.items.find((i) => i.id === itemId)
      if (!item || item.status !== 'pending') continue
      if (isNoStudyDay(item.scheduledDate, current)) return { ok: false, index, error: 'no_study_day' }
      if (breaksNeverRule(item, current)) return { ok: false, index, error: 'student_rule' }
    }
  }
  return { ok: true, steps, snapshot: current, subjects }
}

export type ValidateChangesResult = { ok: true } | { ok: false; index: number; error: ChangeError }

export function validateChanges(changes: ProposedChange[], snapshot: ScheduleSnapshot, ctx: PlanContext = {}): ValidateChangesResult {
  const r = planChanges(changes, snapshot, ctx)
  return r.ok ? { ok: true } : { ok: false, index: r.index, error: r.error }
}
