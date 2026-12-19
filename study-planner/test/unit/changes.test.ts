import { beforeEach, describe, expect, it } from 'vitest'
import type { ProposedChange } from '../../shared/types/planner'
import { planChange, planChanges, renameSubjectInList, resolveItemPatch, resolveNewItem, validateChanges } from '../../shared/utils/changes'
import { changesBodySchema, proposedChangeSchema } from '../../shared/utils/changes-schema'
import { summarizeChange } from '../../shared/utils/change-summary'
import { exam, item, resetIds, snap, TODAY } from './helpers'

beforeEach(() => resetIds())

const S = 'x'
const add = (date: string, over: Partial<Extract<ProposedChange, { op: 'add_item' }>['item']> = {}): ProposedChange => ({
  op: 'add_item', summary: S, item: { date, subject: 'Maths', kind: 'homework', topicOrSection: 'Ex', examId: null, ...over }
})
const upd = (itemId: number, patch: Extract<ProposedChange, { op: 'update_item' }>['patch']): ProposedChange => ({ op: 'update_item', summary: S, itemId, patch })
const errOf = (r: ReturnType<typeof validateChanges>) => (r.ok ? null : `${r.index}:${r.error}`)

describe('resolveItemPatch', () => {
  const s = () => snap({ exams: [exam({ id: 1, subject: 'Maths' }), exam({ id: 2, subject: 'Bio', examDate: '2026-12-18' })] })

  it('exam_prep needs an existing exam and takes its subject', () => {
    const it1 = item({ kind: 'homework', subject: 'Art' })
    const base = { ...s(), items: [it1] }
    expect(resolveItemPatch(it1, { kind: 'exam_prep' }, base)).toMatchObject({ ok: false, error: 'exam_missing' })
    expect(resolveItemPatch(it1, { kind: 'exam_prep', examId: 99 }, base)).toMatchObject({ ok: false, error: 'exam_missing' })
    const r = resolveItemPatch(it1, { kind: 'exam_prep', examId: 2, subject: 'Whatever' }, base)
    expect(r).toMatchObject({ ok: true, next: { kind: 'exam_prep', examId: 2, subject: 'Bio' } })
  })

  it('non exam_prep forces examId null', () => {
    const p = item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' })
    const r = resolveItemPatch(p, { kind: 'vocab', examId: 1 }, { ...s(), items: [p] })
    expect(r).toMatchObject({ ok: true, next: { kind: 'vocab', examId: null } })
  })

  it('homework moves only inside its school-day window', () => {
    const hw = item({ kind: 'homework', scheduledDate: TODAY }) // Monday -> window [Mon, Mon]
    expect(resolveItemPatch(hw, { scheduledDate: '2026-12-15' }, { ...s(), items: [hw] })).toMatchObject({ ok: false, error: 'homework_window' })
    expect(resolveItemPatch(hw, { topicOrSection: ' New  topic ' }, { ...s(), items: [hw] })).toMatchObject({ ok: true, next: { topicOrSection: 'New topic', scheduledDate: TODAY } })
    const friHw = item({ kind: 'homework', scheduledDate: '2026-12-18' }) // Friday -> window [Fri, Sun]
    expect(resolveItemPatch(friHw, { scheduledDate: '2026-12-19' }, { ...s(), items: [friHw] })).toMatchObject({ ok: true })
    expect(resolveItemPatch(friHw, { scheduledDate: '2026-12-21' }, { ...s(), items: [friHw] })).toMatchObject({ ok: false, error: 'homework_window' })
  })

  it('moving or reclassifying re-runs hard placement (exam date, past, revision day; busy days are fine)', () => {
    const p = item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' })
    const full = [item({ scheduledDate: '2026-12-16' }), item({ scheduledDate: '2026-12-16' }), item({ scheduledDate: '2026-12-16' })]
    const base = { ...s(), items: [p, ...full], overrides: [{ date: '2026-12-17', dayType: 'vacation' as const, session: 'normal' as const }] }
    expect(resolveItemPatch(p, { scheduledDate: '2026-12-16' }, base)).toMatchObject({ ok: true })
    expect(resolveItemPatch(p, { scheduledDate: '2026-12-21' }, base)).toMatchObject({ error: 'after_exam_deadline' })
    expect(resolveItemPatch(p, { scheduledDate: '2026-12-10' }, base)).toMatchObject({ error: 'in_past' })
    expect(resolveItemPatch(p, { scheduledDate: '2026-12-17' }, base)).toMatchObject({ ok: true })
    expect(resolveItemPatch(p, { kind: 'revision', scheduledDate: '2026-12-17' }, base)).toMatchObject({ error: 'revision_day_only' })
    expect(resolveItemPatch(p, { examId: 2, scheduledDate: '2026-12-18' }, base)).toMatchObject({ error: 'after_exam_deadline' })
  })

  it('status-only changes skip placement; unparking re-checks; empty patch is rejected', () => {
    const past = item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-10' })
    const base = { ...s(), items: [past] }
    expect(resolveItemPatch(past, { status: 'done' }, base)).toMatchObject({ ok: true })
    expect(resolveItemPatch(past, {}, base)).toMatchObject({ error: 'nothing_to_update' })
    const parked = item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-10', status: 'spillover' })
    expect(resolveItemPatch(parked, { status: 'pending' }, { ...s(), items: [parked] })).toMatchObject({ error: 'in_past' })
    expect(resolveItemPatch(parked, { status: 'done' }, { ...s(), items: [parked] })).toMatchObject({ ok: true, next: { status: 'done' } })
  })

  it('changing the kind of an item on an unchanged past date is not blocked by in_past', () => {
    const past = item({ kind: 'homework', scheduledDate: '2026-12-10' })
    expect(resolveItemPatch(past, { kind: 'vocab' }, { ...s(), items: [past] })).toMatchObject({ ok: true })
  })
})

describe('resolveNewItem', () => {
  it('forces exam subject and null examId for non exam_prep', () => {
    const s = snap({ exams: [exam({ id: 1, subject: 'Maths' })] })
    expect(resolveNewItem({ date: '2026-12-15', subject: 'x', kind: 'exam_prep', examId: 1 }, s)).toEqual({ ok: true, subject: 'Maths', examId: 1, language: null })
    expect(resolveNewItem({ date: '2026-12-15', subject: 'Art', kind: 'homework', examId: 1 }, s)).toEqual({ ok: true, subject: 'Art', examId: null, language: null })
    expect(resolveNewItem({ date: '2026-12-15', subject: 'Art', kind: 'exam_prep' }, s)).toMatchObject({ error: 'exam_missing' })
  })
})

describe('renameSubjectInList', () => {
  it('is case-insensitive and never leaves duplicates', () => {
    expect(renameSubjectInList(['Maths', 'Bio'], 'maths', 'Math')).toEqual(['Math', 'Bio'])
    expect(renameSubjectInList(['Maths', 'Math', 'Bio'], 'Math', 'maths')).toEqual(['Maths', 'Bio'])
  })
})

describe('validateChanges', () => {
  const base = () => {
    resetIds()
    return snap({
      exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-21' })],
      items: [item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' }), item({ kind: 'homework' })]
    })
  }

  it('accepts a valid batch for every op', () => {
    const changes: ProposedChange[] = [
      add('2026-12-16', { kind: 'exam_prep', examId: 1 }),
      upd(1, { scheduledDate: '2026-12-17', notes: 'n' }),
      { op: 'delete_item', summary: S, itemId: 2 },
      { op: 'update_exam', summary: S, examId: 1, patch: { title: 'New', examDate: '2026-12-22' } },
      { op: 'set_day', summary: S, startDate: '2026-12-24', endDate: '2026-12-26', dayType: 'vacation' },
      { op: 'rename_subject', summary: S, from: 'maths', to: 'Math' },
      { op: 'delete_exam', summary: S, examId: 1 }
    ]
    expect(validateChanges(changes, base(), { subjects: ['Maths'] })).toEqual({ ok: true })
  })

  it('reports the index of the first violation', () => {
    expect(errOf(validateChanges([add('2026-12-16'), add('2026-12-10')], base()))).toBe('1:in_past')
    expect(errOf(validateChanges([upd(2, { scheduledDate: '2026-12-15' })], base()))).toBe('0:homework_window')
    expect(errOf(validateChanges([upd(99, { notes: 'x' })], base()))).toBe('0:not_found')
    expect(errOf(validateChanges([add('2026-12-21', { kind: 'exam_prep', examId: 1 })], base()))).toBe('0:after_exam_deadline')
    expect(errOf(validateChanges([{ op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-01' } }], base()))).toBe('0:exam_in_past')
    expect(errOf(validateChanges([{ op: 'delete_exam', summary: S, examId: 7 }], base()))).toBe('0:not_found')
    expect(errOf(validateChanges([{ op: 'set_day', summary: S, startDate: '2026-12-20', endDate: '2026-12-19', session: 'extended' }], base()))).toBe('0:invalid_range')
    expect(errOf(validateChanges([{ op: 'set_day', summary: S, startDate: '2026-12-20', endDate: '2026-12-20' }], base()))).toBe('0:nothing_to_update')
    expect(errOf(validateChanges([{ op: 'set_day', summary: S, startDate: '2026-01-01', endDate: '2028-01-01', session: 'extended' }], base()))).toBe('0:range_too_long')
    expect(errOf(validateChanges([{ op: 'rename_subject', summary: S, from: 'Art', to: 'Music' }], base(), { subjects: ['Maths'] }))).toBe('0:subject_not_found')
    expect(errOf(validateChanges([{ op: 'rename_subject', summary: S, from: 'Art', to: 'Art' }], base()))).toBe('0:nothing_to_change')
    expect(errOf(validateChanges(Array.from({ length: 21 }, () => add('2026-12-16')), base()))).toBe('20:too_many_changes')
  })

  it('later changes see earlier ones, and a 4th item on the same day is allowed', () => {
    const s = snap({ exams: [exam({ id: 1 })] })
    const prep = (d: string) => add(d, { kind: 'exam_prep', examId: 1 })
    expect(validateChanges([prep('2026-12-15'), prep('2026-12-15'), prep('2026-12-15')], s)).toEqual({ ok: true })
    expect(validateChanges([prep('2026-12-15'), prep('2026-12-15'), prep('2026-12-15'), prep('2026-12-15')], s)).toEqual({ ok: true })
    // ...but later changes still see earlier ones: a date after the exam moved earlier is rejected.
    expect(errOf(validateChanges([{ op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-15' } }, prep('2026-12-15')], s))).toBe('1:after_exam_deadline')
  })

  it('a deleted item cannot be edited again', () => {
    const s = snap({ exams: [exam({ id: 1 })], items: [1, 2, 3].map(() => item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' })) })
    const prep = add('2026-12-15', { kind: 'exam_prep', examId: 1 })
    expect(validateChanges([prep], s)).toEqual({ ok: true })
    expect(validateChanges([{ op: 'delete_item', summary: S, itemId: 1 }, prep], s)).toEqual({ ok: true })
    expect(errOf(validateChanges([{ op: 'delete_item', summary: S, itemId: 1 }, upd(1, { notes: 'x' })], s))).toBe('1:not_found')
  })

  it('set_day sets dayType and keeps existing day type when only session is given', () => {
    const s = snap({ overrides: [{ date: '2026-12-16', dayType: 'vacation', session: 'normal' }] })
    const r = planChanges([{ op: 'set_day', summary: S, startDate: '2026-12-16', endDate: '2026-12-17', session: 'extended' }], s)
    expect(r.ok && r.snapshot.overrides).toEqual([
      { date: '2026-12-16', dayType: 'vacation', session: 'extended' },
      { date: '2026-12-17', dayType: 'school', session: 'extended' }
    ])
  })

  it('delete_exam removes unfinished items and detaches done ones; update_exam renames item subjects', () => {
    const s = snap({
      exams: [exam({ id: 1 })],
      items: [item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' }), item({ kind: 'exam_prep', examId: 1, status: 'done' })]
    })
    const del = planChanges([{ op: 'delete_exam', summary: S, examId: 1 }], s)
    expect(del.ok && del.snapshot.items).toHaveLength(1)
    expect(del.ok && del.snapshot.items[0]).toMatchObject({ status: 'done', examId: null })
    const up = planChanges([{ op: 'update_exam', summary: S, examId: 1, patch: { subject: 'Algebra' } }], s)
    expect(up.ok && up.snapshot.items.every((i) => i.subject === 'Algebra')).toBe(true)
  })

  it('rename_subject renames exams and items and returns the new profile list', () => {
    const s = snap({ exams: [exam({ id: 1, subject: 'Maths' })], items: [item({ subject: 'maths' })] })
    const r = planChanges([{ op: 'rename_subject', summary: S, from: 'Maths', to: 'Math' }], s, { subjects: ['Maths', 'Bio'] })
    expect(r.ok && r.snapshot.exams[0]!.subject).toBe('Math')
    expect(r.ok && r.snapshot.items[0]!.subject).toBe('Math')
    expect(r.ok && r.subjects).toEqual(['Math', 'Bio'])
  })
})

describe('schema and summaries', () => {
  it('zod accepts the wire format and rejects bad input', () => {
    const good = { today: TODAY, changes: [{ op: 'delete_item', summary: 'x', itemId: 3 }] }
    expect(changesBodySchema.safeParse(good).success).toBe(true)
    expect(changesBodySchema.safeParse({ today: TODAY, changes: [] }).success).toBe(false)
    expect(changesBodySchema.safeParse({ today: TODAY, changes: [{ op: 'update_item', summary: 'x', itemId: 1, patch: {} }] }).success).toBe(false)
    expect(changesBodySchema.safeParse({ today: TODAY, changes: [{ op: 'nuke', summary: 'x' }] }).success).toBe(false)
    expect(changesBodySchema.safeParse({ today: TODAY, changes: Array.from({ length: 21 }, () => good.changes[0]) }).success).toBe(false)
  })

  it('summaries are written in the student locale', () => {
    const s = snap({ items: [item({ topicOrSection: 'Ex 4' })] })
    expect(summarizeChange({ op: 'delete_item', itemId: 1 }, s, 'en')).toBe('Remove "Ex 4"')
    expect(summarizeChange({ op: 'delete_item', itemId: 1 }, s, 'nl')).toBe('Verwijder "Ex 4"')
  })
})

describe('add_exam', () => {
  const addExam = (over: Record<string, unknown> = {}) =>
    ({ op: 'add_exam', summary: 's', exam: { subject: 'History', title: 'Ch 3', examDate: '2026-12-22', topics: ['War', 'Peace', 'Trade'], ...over } }) as ProposedChange

  it('creates the exam with code-assigned dates, a revision on the day before, and nothing on or after the exam', () => {
    const r = planChange(addExam(), snap())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.step.kind).toBe('insert_exam')
    expect(r.snapshot.exams).toHaveLength(1)
    const items = r.snapshot.items
    expect(items).toHaveLength(4)
    expect(items.every((i) => i.examId === r.snapshot.exams[0]!.id && i.scheduledDate >= TODAY && i.scheduledDate < '2026-12-22')).toBe(true)
    expect(items.filter((i) => i.kind === 'revision')).toHaveLength(1)
    expect(items.find((i) => i.kind === 'revision')!.scheduledDate).toBe('2026-12-21')
  })

  it('refuses an exam date that is not after today', () => {
    expect(planChange(addExam({ examDate: TODAY }), snap())).toEqual({ ok: false, error: 'exam_in_past' })
  })

  it('does not add half an exam when a topic finds no day before it', () => {
    // The only day before the test is a rest day.
    const rest = snap({ overrides: [{ date: TODAY, dayType: 'rest', session: 'normal' }] })
    expect(planChange(addExam({ examDate: '2026-12-15', topics: ['War'] }), rest)).toMatchObject({ ok: false, error: 'exam_no_room' })
  })

  it('is part of the wire format', () => {
    expect(proposedChangeSchema.safeParse(addExam()).success).toBe(true)
    expect(proposedChangeSchema.safeParse(addExam({ topics: [] })).success).toBe(true)
    expect(proposedChangeSchema.safeParse(addExam({ examDate: 'soon' })).success).toBe(false)
  })
})

describe('set_exam_scope', () => {
  it('replaces unfinished topics in order, preserves done items and revision, and re-plans dates', () => {
    const base = snap({
      exams: [exam({ id: 1, subject: 'History', title: 'Ch 3', examDate: '2026-12-22' })],
      items: [
        item({ id: 10, examId: 1, subject: 'History', kind: 'exam_prep', topicOrSection: '3.1 Done', status: 'done', scheduledDate: '2026-12-14' }),
        item({ id: 11, examId: 1, subject: 'History', kind: 'exam_prep', topicOrSection: '3.2 Old', status: 'pending', scheduledDate: '2026-12-15' }),
        item({ id: 12, examId: 1, subject: 'History', kind: 'revision', topicOrSection: 'Revise all topics', status: 'pending', scheduledDate: '2026-12-21' })
      ]
    })
    const change: ProposedChange = { op: 'set_exam_scope', summary: 'Update topics', examId: 1, topics: ['3.3 New A', '3.1 Done', '3.4 New B'] }
    expect(proposedChangeSchema.safeParse(change).success).toBe(true)
    const r = planChange(change, base)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.step.kind).toBe('set_exam_scope')
    if (r.step.kind !== 'set_exam_scope') return
    // Done topic '3.1 Done' is skipped from new pending rows; old pending '3.2 Old' is removed.
    expect(r.step.items.map((i) => i.topicOrSection)).toEqual(['3.3 New A', '3.4 New B'])
    expect(r.snapshot.items.some((i) => i.id === 10 && i.status === 'done')).toBe(true)
    expect(r.snapshot.items.some((i) => i.id === 12 && i.kind === 'revision')).toBe(true)
    expect(r.snapshot.items.some((i) => i.id === 11)).toBe(false)
  })

  it('keeps the planned vocab practice, which the topic list does not show', () => {
    const prep = (id: number, topicOrSection: string, scheduledDate: string) =>
      item({ id, examId: 1, subject: 'French', kind: 'exam_prep', topicOrSection, status: 'pending', scheduledDate })
    const base = snap({
      exams: [exam({ id: 1, subject: 'French', title: 'Ch 3', examDate: '2026-12-22' })],
      items: [prep(10, 'Unit 4 vocabulary', '2026-12-15'), prep(11, 'Vocab practice', '2026-12-16'), prep(12, 'Vocab practice', '2026-12-18')]
    })
    const r = planChange({ op: 'set_exam_scope', summary: '', examId: 1, topics: ['Verbs', 'Vocab practice'] }, base)
    expect(r.ok).toBe(true)
    if (!r.ok || r.step.kind !== 'set_exam_scope') return
    expect(r.step.items.map((i) => i.topicOrSection)).toEqual(['Verbs'])
    expect(r.snapshot.items.map((i) => i.id).filter((id) => id > 0)).toEqual([11, 12])
  })

  it('rejects missing exam, past exam, or no room', () => {
    const past = snap({ exams: [exam({ id: 1, examDate: TODAY })] })
    expect(planChange({ op: 'set_exam_scope', summary: '', examId: 99, topics: ['A'] }, past)).toEqual({ ok: false, error: 'not_found' })
    expect(planChange({ op: 'set_exam_scope', summary: '', examId: 1, topics: ['A'] }, past)).toEqual({ ok: false, error: 'exam_in_past' })
    const rest = snap({
      exams: [exam({ id: 1, examDate: '2026-12-15' })],
      overrides: [{ date: TODAY, dayType: 'rest', session: 'normal' }]
    })
    expect(planChange({ op: 'set_exam_scope', summary: '', examId: 1, topics: ['A'] }, rest)).toEqual({ ok: false, error: 'exam_no_room' })
  })
})
