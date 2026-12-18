/**
 * Schedule checker for the evals: applies whatever the agent proposed to the fixture, the way the API would
 * when the student taps Apply / Save, and judges the calendar that comes out.
 */
import { homeworkWindow, vocabDeadline } from '../../../shared/utils/rules'
import type { IsoDate, TaskKind, ItemStatus, ScheduleSnapshot, StudyItem } from '../../../shared/types/planner'
import { planChange } from '../../../shared/utils/changes'
import { planSchedule, propose } from '../../../shared/utils/engine'
import { dayBudgetMinutes, dayLoadMinutes } from '../../../shared/utils/workload'
import type { AgentResult } from '../types'

/** One thing the student could end up with: a single proposal, or one of several option cards. */
export interface Outcome {
  label: string
  after: ScheduleSnapshot
  /** The API would refuse (part of) this proposal. */
  errors: string[]
}

type Applicable = Pick<AgentResult, 'reply' | 'proposedItem' | 'proposedChanges' | 'proposeParams'>

export function hasProposal(result: Applicable & Pick<AgentResult, 'proposedSubjects'>): boolean {
  return Boolean(result.proposedItem || result.proposedChanges?.length || result.proposedSubjects)
}

export function applyProposal(result: Applicable, before: ScheduleSnapshot, allowOverride = false): Outcome[] {
  const out: Outcome[] = []
  if (result.proposedItem) {
    const r = planChange({ op: 'add_item', summary: '', item: result.proposedItem }, before)
    out.push(r.ok ? { label: 'new item', after: r.snapshot, errors: [] } : { label: 'new item', after: before, errors: [`refused: ${r.error}`] })
  }

  if (result.proposedChanges?.length) {
    const { assessment, options } = propose(result.proposedChanges, before, result.proposeParams ?? {}, { locale: 'en' })
    const option = options[0]
    if (!option) out.push({ label: 'changes', after: before, errors: [`change ${assessment.index} is refused: ${assessment.error}`] })
    else {
      const r = planSchedule(option.changes, before, { direct: allowOverride })
      out.push(r.ok ? { label: 'changes', after: r.plan.snapshot, errors: [] } : { label: 'changes', after: before, errors: [`change ${r.index} is refused: ${r.error}`] })
    }
  }

  return out
}

interface ItemMatch {
  subject?: string
  category?: TaskKind
  dates?: IsoDate[]
}

/** What a case expects of the resulting calendar. Every option card shown to the student must satisfy it. */
export interface ScheduleExpect {
  /** No pending item may match any of these. */
  none?: ItemMatch[]
  /** These existing items must end up like this. */
  items?: Array<{ id: number; date?: IsoDate; status?: ItemStatus }>
  /** The only existing items that may differ in date or status. Omit to allow any movable item to change. */
  onlyChanged?: number[]
  /** Items that may disappear. Any other disappearance fails. */
  deleted?: number[]
  exams?: Array<{ id: number; examDate: IsoDate }>
  examsGone?: number[]
  commitments?: Array<{ weekday: number }>
  /** Engine settings the student must end up with. */
  constraints?: Record<string, number>
  /** No day that got busier may end above its budget times this. */
  maxLoadRatio?: number
  /** The student asked for something that breaks a planning rule: the card must offer it with an override. */
  needsOverride?: boolean
  /** A reply without any proposal is also fine (e.g. there is nowhere to move things). */
  allowNoProposal?: boolean
}

const name = (i: StudyItem) => `#${i.id} ${i.subject} "${i.topicOrSection}"`

/** Things that must hold for every proposal, whatever was asked. */
export function checkInvariants(before: ScheduleSnapshot, after: ScheduleSnapshot, allowedDeletes: number[] = []): string[] {
  const problems: string[] = []
  const afterById = new Map(after.items.map((i) => [i.id, i]))
  const beforeById = new Map(before.items.map((i) => [i.id, i]))

  for (const b of before.items) {
    const a = afterById.get(b.id)
    if (!a) {
      if (!allowedDeletes.includes(b.id)) problems.push(`${name(b)} disappeared`)
      continue
    }
    if (a.scheduledDate !== b.scheduledDate && b.kind !== 'exam_prep') {
      // Homework moves only inside its window; vocab up to its language's exam; revision is fixed to the day before its exam.
      const win = b.kind === 'homework' ? homeworkWindow(b.scheduledDate, before.overrides) : null
      const deadline = b.kind === 'vocab' ? vocabDeadline(b.language ?? b.subject, before.exams) : null
      const inside = win ? a.scheduledDate >= win.from && a.scheduledDate <= win.until : b.kind === 'vocab' ? !deadline || a.scheduledDate <= deadline : false
      if (!inside) problems.push(`${b.kind} ${name(b)} moved ${b.scheduledDate} -> ${a.scheduledDate}`)
    }
    if (b.status === 'done' && (a.status !== 'done' || a.scheduledDate !== b.scheduledDate)) problems.push(`finished ${name(b)} was changed`)
  }

  for (const a of after.items) {
    if (a.kind !== 'exam_prep' || a.status !== 'pending') continue
    const b = beforeById.get(a.id)
    const touched = !b || b.scheduledDate !== a.scheduledDate || b.status !== a.status
    if (touched && a.scheduledDate < before.today) problems.push(`${name(a)} is planned in the past (${a.scheduledDate})`)
    const exam = after.exams.find((e) => e.id === a.examId)
    const examBefore = before.exams.find((e) => e.id === a.examId)
    const examMoved = exam && examBefore && exam.examDate !== examBefore.examDate
    if (exam && (touched || examMoved) && a.scheduledDate >= exam.examDate) problems.push(`${name(a)} is on ${a.scheduledDate}, not before its test on ${exam.examDate}`)
  }
  return problems
}

export function checkExpectations(e: ScheduleExpect, before: ScheduleSnapshot, after: ScheduleSnapshot): string[] {
  const problems: string[] = []
  for (const m of e.none ?? []) {
    for (const i of after.items) {
      if (i.status !== 'pending') continue
      if (m.subject && i.subject.toLowerCase() !== m.subject.toLowerCase()) continue
      if (m.category && i.kind !== m.category) continue
      if (m.dates && !m.dates.includes(i.scheduledDate)) continue
      problems.push(`${name(i)} is still planned on ${i.scheduledDate}`)
    }
  }
  for (const want of e.items ?? []) {
    const i = after.items.find((x) => x.id === want.id)
    if (!i) problems.push(`item #${want.id} is gone`)
    else {
      if (want.date && i.scheduledDate !== want.date) problems.push(`${name(i)} is on ${i.scheduledDate}, expected ${want.date}`)
      if (want.status && i.status !== want.status) problems.push(`${name(i)} is ${i.status}, expected ${want.status}`)
    }
  }
  if (e.onlyChanged) {
    for (const b of before.items) {
      const a = after.items.find((x) => x.id === b.id)
      if (!a || e.onlyChanged.includes(b.id)) continue
      if (a.scheduledDate !== b.scheduledDate || a.status !== b.status) problems.push(`${name(b)} changed but was not asked about (${b.scheduledDate} ${b.status} -> ${a.scheduledDate} ${a.status})`)
    }
  }
  for (const id of e.deleted ?? []) if (after.items.some((i) => i.id === id)) problems.push(`item #${id} should have been removed`)
  for (const want of e.exams ?? []) {
    const x = after.exams.find((ex) => ex.id === want.id)
    if (x?.examDate !== want.examDate) problems.push(`exam #${want.id} is on ${x?.examDate ?? 'nothing (gone)'}, expected ${want.examDate}`)
  }
  for (const id of e.examsGone ?? []) if (after.exams.some((x) => x.id === id)) problems.push(`exam #${id} should have been removed`)
  for (const want of e.commitments ?? []) {
    if (!(after.commitments ?? []).some((c) => c.weekday === want.weekday)) problems.push(`no weekly activity on weekday ${want.weekday}`)
  }
  for (const [key, value] of Object.entries(e.constraints ?? {})) {
    const got = (after.settings as Record<string, unknown> | undefined)?.[key]
    if (got !== value) problems.push(`setting ${key} is ${got ?? 'unset'}, expected ${value}`)
  }
  if (e.maxLoadRatio != null) {
    for (const date of new Set(after.items.map((i) => i.scheduledDate))) {
      if (date < before.today) continue
      const load = dayLoadMinutes(date, after)
      const budget = dayBudgetMinutes(date, after)
      if (load > dayLoadMinutes(date, before) && load > budget * e.maxLoadRatio) problems.push(`${date} becomes too full: ${load} min (budget ${budget})`)
    }
  }
  return problems
}

/** All schedule failures of one agent result. Invariants always run; `expect` adds the case's own wishes. */
export function checkSchedule(result: Applicable, before: ScheduleSnapshot, expect?: ScheduleExpect): string[] {
  const outcomes = applyProposal(result, before, expect?.needsOverride)
  if (expect?.needsOverride) {
    // The invariants are exactly what the student chose to break; only check that it can be applied with a yes.
    if (outcomes.length === 0) return ['no schedule proposal was made']
    return outcomes.flatMap((o) => [...o.errors, ...checkExpectations(expect, before, o.after)].map((p) => `[${o.label}] ${p}`))
  }
  if (outcomes.length === 0) return expect && !expect.allowNoProposal ? ['no schedule proposal was made'] : []
  return outcomes.flatMap((o) =>
    [...o.errors, ...checkInvariants(before, o.after, expect?.deleted), ...(expect ? checkExpectations(expect, before, o.after) : [])].map((p) => `[${o.label}] ${p}`)
  )
}
