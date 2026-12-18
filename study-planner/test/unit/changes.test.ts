import { beforeEach, describe, expect, it } from 'vitest'
import type { ProposedChange } from '../../shared/types/planner'
import { planChanges, renameSubjectInList, resolveItemPatch, resolveNewItem, validateChanges } from '../../shared/utils/changes'
import { changesBodySchema } from '../../shared/utils/changes-schema'
import { summarizeChange } from '../../shared/utils/change-summary'
import { exam, item, resetIds, snap, TODAY } from './helpers'

beforeEach(() => resetIds())

const S = 'x'
const add = (date: string, over: Partial<Extract<ProposedChange, { op: 'add_item' }>['item']> = {}): ProposedChange => ({
  op: 'add_item', summary: S, item: { date, subject: 'Maths', category: 'homework', topicOrSection: 'Ex', examId: null, ...over }
})
const upd = (itemId: number, patch: Extract<ProposedChange, { op: 'update_item' }>['patch']): ProposedChange => ({ op: 'update_item', summary: S, itemId, patch })
const errOf = (r: ReturnType<typeof validateChanges>) => (r.ok ? null : `${r.index}:${r.error}`)

describe('resolveItemPatch', () => {
  const s = () => snap({ exams: [exam({ id: 1, subject: 'Maths' }), exam({ id: 2, subject: 'Bio', examDate: '2026-12-18' })] })

  it('exam_prep needs an existing exam and takes its subject', () => {
    const it1 = item({ category: 'homework', subject: 'Art' })
    const base = { ...s(), items: [it1] }
    expect(resolveItemPatch(it1, { category: 'exam_prep' }, base)).toMatchObject({ ok: false, error: 'exam_missing' })
    expect(resolveItemPatch(it1, { category: 'exam_prep', examId: 99 }, base)).toMatchObject({ ok: false, error: 'exam_missing' })
    const r = resolveItemPatch(it1, { category: 'exam_prep', examId: 2, subject: 'Whatever' }, base)
    expect(r).toMatchObject({ ok: true, next: { category: 'exam_prep', examId: 2, subject: 'Bio' } })
  })

  it('non exam_prep forces examId null', () => {
    const p = item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' })
    const r = resolveItemPatch(p, { category: 'next_day_prep', examId: 1 }, { ...s(), items: [p] })
    expect(r).toMatchObject({ ok: true, next: { category: 'next_day_prep', examId: null } })
  })

  it('homework keeps its date', () => {
    const hw = item({ category: 'homework' })
    expect(resolveItemPatch(hw, { scheduledDate: '2026-12-15' }, { ...s(), items: [hw] })).toMatchObject({ ok: false, error: 'homework_fixed' })
    expect(resolveItemPatch(hw, { topicOrSection: ' New  topic ' }, { ...s(), items: [hw] })).toMatchObject({ ok: true, next: { topicOrSection: 'New topic', scheduledDate: TODAY } })
  })

  it('moving or reclassifying re-runs placement (vacation mask, exam date, past; busy days are fine)', () => {
    const p = item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' })
    const full = [item({ scheduledDate: '2026-12-16' }), item({ scheduledDate: '2026-12-16' }), item({ scheduledDate: '2026-12-16' })]
    const base = { ...s(), items: [p, ...full], overrides: [{ date: '2026-12-17', dayType: 'vacation' as const, maxSlots: 3 }] }
    // A 4th item on a day is allowed: no hard cap.
    expect(resolveItemPatch(p, { scheduledDate: '2026-12-16' }, base)).toMatchObject({ ok: true })
    expect(resolveItemPatch(p, { scheduledDate: '2026-12-21' }, base)).toMatchObject({ error: 'after_exam_deadline' })
    expect(resolveItemPatch(p, { scheduledDate: '2026-12-10' }, base)).toMatchObject({ error: 'in_past' })
    expect(resolveItemPatch(p, { scheduledDate: '2026-12-17' }, base)).toMatchObject({ ok: true }) // exam_prep ok on vacation
    expect(resolveItemPatch(p, { category: 'next_day_prep', scheduledDate: '2026-12-17' }, base)).toMatchObject({ error: 'category_not_allowed' })
    // Exam moved to an earlier exam: the item's date must be before the new exam.
    expect(resolveItemPatch(p, { examId: 2, scheduledDate: '2026-12-18' }, base)).toMatchObject({ error: 'after_exam_deadline' })
  })

  it('status-only changes skip placement; unparking re-checks; empty patch is rejected', () => {
    const past = item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-10' })
    const base = { ...s(), items: [past] }
    expect(resolveItemPatch(past, { status: 'done' }, base)).toMatchObject({ ok: true })
    expect(resolveItemPatch(past, {}, base)).toMatchObject({ error: 'nothing_to_update' })
    const parked = item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-10', status: 'spillover' })
    expect(resolveItemPatch(parked, { status: 'pending' }, { ...s(), items: [parked] })).toMatchObject({ error: 'in_past' })
  })

  it('changing the category of an item on an unchanged past date is not blocked by in_past', () => {
    const past = item({ category: 'homework', scheduledDate: '2026-12-10' })
    expect(resolveItemPatch(past, { category: 'next_day_prep' }, { ...s(), items: [past] })).toMatchObject({ ok: true })
  })
})

describe('resolveNewItem', () => {
  it('forces exam subject and null examId for non exam_prep', () => {
    const s = snap({ exams: [exam({ id: 1, subject: 'Maths' })] })
    expect(resolveNewItem({ date: '2026-12-15', subject: 'x', category: 'exam_prep', examId: 1 }, s)).toEqual({ ok: true, subject: 'Maths', examId: 1 })
    expect(resolveNewItem({ date: '2026-12-15', subject: 'Art', category: 'homework', examId: 1 }, s)).toEqual({ ok: true, subject: 'Art', examId: null })
    expect(resolveNewItem({ date: '2026-12-15', subject: 'Art', category: 'exam_prep' }, s)).toMatchObject({ error: 'exam_missing' })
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
      items: [item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' }), item({ category: 'homework' })]
    })
  }

  it('accepts a valid batch for every op', () => {
    const changes: ProposedChange[] = [
      add('2026-12-16', { category: 'exam_prep', examId: 1 }),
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
    expect(errOf(validateChanges([upd(2, { scheduledDate: '2026-12-15' })], base()))).toBe('0:homework_fixed')
    expect(errOf(validateChanges([upd(99, { notes: 'x' })], base()))).toBe('0:not_found')
    expect(errOf(validateChanges([add('2026-12-21', { category: 'exam_prep', examId: 1 })], base()))).toBe('0:after_exam_deadline')
    expect(errOf(validateChanges([{ op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-01' } }], base()))).toBe('0:exam_in_past')
    expect(errOf(validateChanges([{ op: 'delete_exam', summary: S, examId: 7 }], base()))).toBe('0:not_found')
    expect(errOf(validateChanges([{ op: 'set_day', summary: S, startDate: '2026-12-20', endDate: '2026-12-19', maxSlots: 1 }], base()))).toBe('0:invalid_range')
    expect(errOf(validateChanges([{ op: 'set_day', summary: S, startDate: '2026-12-20', endDate: '2026-12-20' }], base()))).toBe('0:nothing_to_update')
    expect(errOf(validateChanges([{ op: 'set_day', summary: S, startDate: '2026-01-01', endDate: '2028-01-01', maxSlots: 1 }], base()))).toBe('0:range_too_long')
    expect(errOf(validateChanges([{ op: 'rename_subject', summary: S, from: 'Art', to: 'Music' }], base(), { subjects: ['Maths'] }))).toBe('0:subject_not_found')
    expect(errOf(validateChanges([{ op: 'rename_subject', summary: S, from: 'Art', to: 'Art' }], base()))).toBe('0:nothing_to_change')
    expect(errOf(validateChanges(Array.from({ length: 21 }, () => add('2026-12-16')), base()))).toBe('20:too_many_changes')
  })

  it('later changes see earlier ones, and a 4th item on the same day is allowed', () => {
    const s = snap({ exams: [exam({ id: 1 })] })
    const prep = (d: string) => add(d, { category: 'exam_prep', examId: 1 })
    expect(validateChanges([prep('2026-12-15'), prep('2026-12-15'), prep('2026-12-15')], s)).toEqual({ ok: true })
    expect(validateChanges([prep('2026-12-15'), prep('2026-12-15'), prep('2026-12-15'), prep('2026-12-15')], s)).toEqual({ ok: true })
    // ...but later changes still see earlier ones: a date after the exam moved earlier is rejected.
    expect(errOf(validateChanges([{ op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-15' } }, prep('2026-12-15')], s))).toBe('1:after_exam_deadline')
  })

  it('a deleted item cannot be edited again', () => {
    const s = snap({ exams: [exam({ id: 1 })], items: [1, 2, 3].map(() => item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' })) })
    const prep = add('2026-12-15', { category: 'exam_prep', examId: 1 })
    expect(validateChanges([prep], s)).toEqual({ ok: true })
    expect(validateChanges([{ op: 'delete_item', summary: S, itemId: 1 }, prep], s)).toEqual({ ok: true })
    expect(errOf(validateChanges([{ op: 'delete_item', summary: S, itemId: 1 }, upd(1, { notes: 'x' })], s))).toBe('1:not_found')
  })

  it('set_day vacation parks next-day prep (not homework), and affects later placement', () => {
    const s = snap({ items: [item({ category: 'next_day_prep', scheduledDate: '2026-12-16' })] })
    const r = planChanges([{ op: 'set_day', summary: S, startDate: '2026-12-16', endDate: '2026-12-17', dayType: 'vacation' }, { op: 'add_item', summary: S, item: { date: '2026-12-17', subject: 'Maths', category: 'next_day_prep', topicOrSection: 'x', examId: null } }], s)
    expect(r).toMatchObject({ ok: false, index: 1, error: 'category_not_allowed' })
    const ok = planChanges([{ op: 'set_day', summary: S, startDate: '2026-12-16', endDate: '2026-12-16', dayType: 'vacation' }], s)
    expect(ok.ok && ok.snapshot.items[0]!.status).toBe('spillover')
    expect(ok.ok && ok.snapshot.overrides).toEqual([{ date: '2026-12-16', dayType: 'vacation', maxSlots: 4 }])
  })

  it('set_day keeps the existing day type when only max_slots is given', () => {
    const s = snap({ overrides: [{ date: '2026-12-16', dayType: 'vacation', maxSlots: 3 }] })
    const r = planChanges([{ op: 'set_day', summary: S, startDate: '2026-12-16', endDate: '2026-12-17', maxSlots: 1 }], s)
    expect(r.ok && r.snapshot.overrides).toEqual([
      { date: '2026-12-16', dayType: 'vacation', maxSlots: 1 },
      { date: '2026-12-17', dayType: 'school', maxSlots: 1 }
    ])
  })

  it('delete_exam removes unfinished items and detaches done ones; update_exam renames item subjects', () => {
    const s = snap({
      exams: [exam({ id: 1 })],
      items: [item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' }), item({ category: 'exam_prep', examId: 1, status: 'done' })]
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

describe('homework cannot be moved through a list of changes', () => {
  const s = snap({ items: [item({ id: 9, category: 'homework', examId: null, subject: 'Biology', topicOrSection: 'Ex 4', scheduledDate: '2026-12-16' })] })
  const del: ProposedChange = { op: 'delete_item', summary: '', itemId: 9 }
  const add = (date: string, subject = 'Biology', topicOrSection = 'Ex 4'): ProposedChange => ({ op: 'add_item', summary: '', item: { date, subject, category: 'homework', topicOrSection, examId: null } })

  it.each([
    ['delete, then re-add on another day', [del, add('2026-12-20')], 1],
    ['add on another day, then delete', [add('2026-12-20'), del], 0],
    ['re-add with reworded topic', [del, add('2026-12-20', 'biology', 'Exercise four')], 1],
    ['change category, then move', [{ op: 'update_item', summary: '', itemId: 9, patch: { category: 'next_day_prep' } }, { op: 'update_item', summary: '', itemId: 9, patch: { scheduledDate: '2026-12-18' } }], 1]
  ] as Array<[string, ProposedChange[], number]>)('refuses: %s', (_name, changes, index) => {
    expect(planChanges(changes, s)).toEqual({ ok: false, index, error: 'homework_fixed' })
  })

  it.each([
    ['delete only', [del]],
    ['edit the text on the same day', [del, add('2026-12-16', 'Biology', 'Ex 5')]],
    ['add more homework, keep the old one', [add('2026-12-20')]],
    ['delete and add another subject', [del, add('2026-12-18', 'Maths')]]
  ] as Array<[string, ProposedChange[]]>)('allows: %s', (_name, changes) => {
    expect(planChanges(changes, s).ok).toBe(true)
  })
})
