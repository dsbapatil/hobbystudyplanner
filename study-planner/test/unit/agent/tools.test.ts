import { beforeEach, describe, expect, it } from 'vitest'
import type { StudentProfile } from '../../../shared/types/planner'
import { buildFunctionDeclarations, executeTool, TOOLS } from '../../../server/agent/tools'
import { checkProposalRules } from '../../../server/agent/evals/checks'
import { exam, item, resetIds, snap, TODAY } from '../helpers'

const profile: StudentProfile = { name: 'Sam', schoolYear: '3 havo', locale: 'en', subjects: ['Maths'], notes: '' }
const run = (name: string, args: unknown, snapshot = snap()) => executeTool(name, args, { snapshot, profile })

beforeEach(() => resetIds())

describe('registry and declarations', () => {
  it('has the closed tool list', () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      'get_schedule', 'get_exams', 'get_overdue', 'find_free_slots',
      'propose_exam_plan', 'propose_reshuffle', 'propose_item', 'propose_lighten_day', 'show_widget'
    ])
  })

  it('declarations are generated from the zod schemas', () => {
    const decls = buildFunctionDeclarations()
    expect(decls).toHaveLength(TOOLS.length)
    const plan = decls.find((d) => d.name === 'propose_exam_plan')!
    const schema = plan.parametersJsonSchema as any
    expect(schema.type).toBe('object')
    expect(Object.keys(schema.properties).sort()).toEqual(['exam_date', 'subject', 'title', 'topics'])
    expect(schema.required.sort()).toEqual(['exam_date', 'subject', 'title', 'topics'])
    const free = decls.find((d) => d.name === 'find_free_slots')!.parametersJsonSchema as any
    expect(free.required).toEqual(['count'])
    expect(JSON.stringify(decls)).not.toContain('$schema')
  })

  it('returns structured errors instead of throwing', () => {
    expect(run('nope', {}).result).toMatchObject({ ok: false, error: 'unknown_tool' })
    const bad = run('get_schedule', { from: 'tomorrow', to: '2026-12-20' })
    expect(bad.ok).toBe(false)
    expect(bad.result).toMatchObject({ ok: false, error: 'invalid_arguments' })
    expect(run('propose_exam_plan', { subject: 'x' }).result).toMatchObject({ error: 'invalid_arguments' })
  })
})

describe('read tools', () => {
  it('get_schedule lists days, types, load and items', () => {
    const s = snap({ items: [item({ scheduledDate: '2026-12-14' }), item({ scheduledDate: '2026-12-14', status: 'spillover' })] })
    const out: any = run('get_schedule', { from: '2026-12-14', to: '2026-12-20' }, s).result
    expect(out.days).toHaveLength(7)
    expect(out.days[0]).toMatchObject({ date: '2026-12-14', type: 'school', load: '1/3', free: 2 })
    expect(out.days[5]).toMatchObject({ date: '2026-12-19', type: 'weekend' })
  })

  it('get_schedule rejects reversed and huge ranges', () => {
    expect(run('get_schedule', { from: '2026-12-20', to: '2026-12-14' }).result).toMatchObject({ error: 'invalid_range' })
    expect(run('get_schedule', { from: '2026-12-01', to: '2027-03-01' }).result).toMatchObject({ error: 'range_too_large' })
  })

  it('get_exams shows only upcoming exams with prep progress', () => {
    const s = snap({
      exams: [exam({ id: 1, examDate: '2026-12-21' }), exam({ id: 2, subject: 'Old', examDate: '2026-12-01' })],
      items: [
        item({ category: 'exam_prep', examId: 1, status: 'done' }),
        item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-10' }),
        item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-16' })
      ]
    })
    const out: any = run('get_exams', {}, s).result
    expect(out.exams).toHaveLength(1)
    expect(out.exams[0]).toMatchObject({ id: 1, days_left: 7, prep: { total: 3, done: 1, pending: 2, overdue: 1 } })
  })

  it('get_overdue flags what can be rescheduled', () => {
    const s = snap({
      exams: [exam()],
      items: [
        item({ category: 'homework', scheduledDate: '2026-12-11' }),
        item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-11' }),
        item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-11', status: 'done' })
      ]
    })
    const out: any = run('get_overdue', {}, s).result
    expect(out.count).toBe(2)
    expect(out.items.map((i: any) => i.reschedulable)).toEqual([false, true])
  })

  it('find_free_slots skips full days and respects count and before_date', () => {
    const s = snap({ items: [item(), item(), item()] }) // today is full
    const out: any = run('find_free_slots', { before_date: '2026-12-18', count: 5 }, s).result
    expect(out.days.map((d: any) => d.date)).toEqual(['2026-12-15', '2026-12-16', '2026-12-17'])
    expect(run('find_free_slots', { count: 2 }, s).result).toMatchObject({ days: [{ date: '2026-12-15' }, { date: '2026-12-16' }] })
    const weekend: any = run(
      'find_free_slots',
      { before_date: '2026-12-21', count: 14 },
      snap({ overrides: [{ date: '2026-12-18', dayType: 'vacation', maxSlots: 3 }] })
    ).result
    expect(weekend.days.find((d: any) => d.date === '2026-12-19')).toMatchObject({ type: 'weekend', homework_allowed: true })
    expect(weekend.days.find((d: any) => d.date === '2026-12-18')).toMatchObject({ type: 'vacation', homework_allowed: false })
  })

  it('find_free_slots never scans beyond the search horizon', () => {
    const out: any = run('find_free_slots', { before_date: '2099-01-01', count: 14 }).result
    expect(out.days).toHaveLength(14)
  })
})

describe('propose_exam_plan', () => {
  it('uses code-assigned dates that respect the rules', () => {
    const r = run('propose_exam_plan', { subject: 'Chemistry', title: 'Test', exam_date: '2026-12-21', topics: ['a', 'b', 'c', 'd'] })
    expect(r.ok).toBe(true)
    expect(r.proposal?.intent).toBe('plan_exam')
    expect(r.proposal?.targetMode).toBe('exam_planning')
    const draft = r.proposal!.payload!.syllabusDraft!
    expect(draft.items.every((i) => i.scheduledDate && i.scheduledDate < '2026-12-21' && i.scheduledDate >= TODAY)).toBe(true)
    expect(checkProposalRules(snap(), { reply: { replyText: 'x', intent: 'plan_exam', payload: r.proposal!.payload } })).toEqual([])
  })

  it('rejects exam dates that are not in the future', () => {
    expect(run('propose_exam_plan', { subject: 'X', title: 'T', exam_date: TODAY, topics: ['a'] }).result).toMatchObject({ error: 'exam_not_in_future' })
    expect(run('propose_exam_plan', { subject: 'X', title: 'T', exam_date: '2026-12-01', topics: ['a'] }).proposal).toBeUndefined()
  })

  it('reports topics that do not fit instead of overfilling days', () => {
    const items = ['2026-12-15', '2026-12-16'].flatMap((d) => [item({ scheduledDate: d }), item({ scheduledDate: d }), item({ scheduledDate: d })])
    const r = run('propose_exam_plan', { subject: 'Bio', title: 'T', exam_date: '2026-12-17', topics: ['a', 'b', 'c', 'd'] }, snap({ items }))
    const out: any = r.result
    expect(out.unscheduled).toBe(1) // only today has room (3 slots) for 4 topics
    expect(out.scheduled).toBe(3)
    expect(r.proposal?.intent).toBe('plan_exam')
  })

  it('trims and de-duplicates topics', () => {
    const r = run('propose_exam_plan', { subject: ' Bio ', title: 'T', exam_date: '2026-12-21', topics: [' cells ', 'cells', 'dna'] })
    expect(r.proposal!.payload!.syllabusDraft!.items).toHaveLength(2)
    expect(r.proposal!.payload!.syllabusDraft!.subject).toBe('Bio')
  })
})

describe('propose_reshuffle', () => {
  it('returns deterministic options and carries them as the proposal', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-19' })], items: [item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-11' })] })
    const r = run('propose_reshuffle', {}, s)
    expect(r.proposal?.intent).toBe('reshuffle')
    expect(r.proposal?.targetMode).toBe('behind_schedule')
    expect(r.proposal!.payload!.reshuffleOptions!.length).toBeGreaterThanOrEqual(2)
    expect(r.proposal!.payload!.targetItemIds).toEqual([1])
  })

  it('never moves homework even when asked by id', () => {
    const s = snap({ items: [item({ category: 'homework', scheduledDate: '2026-12-11' })] })
    const r = run('propose_reshuffle', { item_ids: [1] }, s)
    expect(r.proposal).toBeUndefined()
    expect((r.result as any).ignored_item_ids).toEqual([1])
  })

  it('has no proposal when nothing is overdue', () => {
    const r = run('propose_reshuffle', {})
    expect(r.ok).toBe(true)
    expect(r.proposal).toBeUndefined()
  })
})

describe('propose_item', () => {
  it('accepts homework on a free school day', () => {
    const r = run('propose_item', { date: TODAY, subject: 'Maths', category: 'homework', topic: 'Ex 7' })
    expect(r.proposal?.intent).toBe('add_item')
    expect(r.proposal?.proposedItem).toMatchObject({ date: TODAY, category: 'homework', examId: null })
  })

  it('accepts homework on a Saturday and refuses homework on a vacation day', () => {
    const sat = run('propose_item', { date: '2026-12-19', subject: 'Maths', category: 'homework', topic: 'Ex 7' })
    expect(sat.ok).toBe(true)
    expect(sat.proposal?.intent).toBe('add_item')
    expect(sat.proposal?.proposedItem).toMatchObject({ date: '2026-12-19', category: 'homework' })

    const vacSnap = snap({ overrides: [{ date: '2026-12-19', dayType: 'vacation', maxSlots: 3 }] })
    const vac = run('propose_item', { date: '2026-12-19', subject: 'Maths', category: 'homework', topic: 'Ex 7' }, vacSnap)
    expect(vac.ok).toBe(false)
    expect(vac.proposal).toBeUndefined()
    expect(vac.result).toMatchObject({ error: 'category_not_allowed', day_type: 'vacation', next_possible_date: '2026-12-20' })
  })

  it('refuses exam_prep on a full day and offers the next free date, while allowing homework', () => {
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })], items: [item(), item(), item()] })
    const r = run('propose_item', { date: TODAY, subject: 'Maths', category: 'exam_prep', topic: 'x' }, s)
    expect(r.result).toMatchObject({ error: 'day_full', next_possible_date: '2026-12-15' })
    const hw = run('propose_item', { date: TODAY, subject: 'Maths', category: 'homework', topic: 'x' }, s)
    expect(hw.ok).toBe(true)
  })

  it('refuses past dates', () => {
    expect(run('propose_item', { date: '2026-12-10', subject: 'Maths', category: 'homework', topic: 'x' }).result).toMatchObject({ error: 'in_past' })
  })

  it('finds the exam for exam_prep and enforces the deadline', () => {
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })] })
    const good = run('propose_item', { date: '2026-12-20', subject: 'maths', category: 'exam_prep', topic: 'Fractions' }, s)
    expect(good.proposal?.proposedItem).toMatchObject({ examId: 5, date: '2026-12-20' })
    expect(run('propose_item', { date: '2026-12-21', subject: 'Maths', category: 'exam_prep', topic: 'x' }, s).result).toMatchObject({ error: 'after_exam_deadline' })
    expect(run('propose_item', { date: '2026-12-16', subject: 'Biology', category: 'exam_prep', topic: 'x' }, s).result).toMatchObject({ error: 'exam_missing' })
  })
})

describe('propose_lighten_day', () => {
  const loaded = () =>
    snap({
      exams: [exam({ id: 1, examDate: '2026-12-22' }), exam({ id: 2, subject: 'History', examDate: '2026-12-19' })],
      items: [
        item({ category: 'homework' }),
        item({ category: 'exam_prep', examId: 1, topicOrSection: 'Fractions' }),
        item({ category: 'exam_prep', examId: 2, subject: 'History', topicOrSection: 'WW2' })
      ]
    })

  it('moves 1-2 exam_prep items to later free days and never the homework', () => {
    const s = loaded()
    const r = run('propose_lighten_day', { date: TODAY }, s)
    expect(r.proposal?.intent).toBe('lighten_today')
    const opt = r.proposal!.payload!.reshuffleOptions![0]!
    expect(opt.moves.length).toBeGreaterThanOrEqual(1)
    expect(opt.moves.length).toBeLessThanOrEqual(2)
    expect(opt.moves.every((m) => m.itemId !== 1 && m.newDate! > TODAY && m.newStatus === 'pending')).toBe(true)
    // Maths (the later exam) is moved first.
    expect(opt.moves[0]!.itemId).toBe(2)
    expect(checkProposalRules(s, { reply: { replyText: 'x', intent: 'lighten_today', payload: r.proposal!.payload } })).toEqual([])
  })

  it('uses locale text', () => {
    const r = executeTool('propose_lighten_day', { date: TODAY }, { snapshot: loaded(), profile: { ...profile, locale: 'nl' } })
    expect(JSON.stringify(r.proposal!.payload)).toContain('Maak de dag lichter')
  })

  it('proposes nothing when only homework is planned', () => {
    const r = run('propose_lighten_day', { date: TODAY }, snap({ items: [item(), item()] }))
    expect(r.proposal).toBeUndefined()
    expect((r.result as any).moved).toBe(0)
  })

  it('proposes nothing when there is no room anywhere before the exams', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-15' })], items: [item({ category: 'exam_prep', examId: 1 })] })
    expect(run('propose_lighten_day', { date: TODAY }, s).proposal).toBeUndefined()
  })

  it('rejects past dates', () => {
    expect(run('propose_lighten_day', { date: '2026-12-01' }).result).toMatchObject({ error: 'in_past' })
  })
})

describe('show_widget', () => {
  it('only accepts the agent modes', () => {
    expect(run('show_widget', { mode: 'behind_schedule' }).widgetMode).toBe('behind_schedule')
    expect(run('show_widget', { mode: 'day_complete' }).result).toMatchObject({ error: 'invalid_arguments' })
  })
})
