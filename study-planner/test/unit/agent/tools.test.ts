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
      'get_schedule', 'get_exams', 'get_progress', 'get_item_notes',
      'find_options', 'propose_exam_plan', 'propose_changes', 'schedule',
      'save_memory', 'forget_memory', 'report_issue', 'load_skill'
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
    const exams = decls.find((d) => d.name === 'get_exams')!.parametersJsonSchema as any
    expect(Object.keys(exams.properties).sort()).toEqual(['exam_id', 'subject'])
    expect(exams.required ?? []).toEqual([])
    const schedule = decls.find((d) => d.name === 'get_schedule')!.parametersJsonSchema as any
    expect(schedule.required ?? []).toEqual([])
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
    expect(out.days[0]).toMatchObject({ date: '2026-12-14', type: 'school', loadMinutes: 40, budgetMinutes: 120, revision_day: false })
    expect(out.days[0].items[0]).toMatchObject({ est_minutes: 40 })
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

  it('get_schedule always lists overdue items and flags what can be rescheduled', () => {
    const s = snap({
      exams: [exam()],
      items: [
        item({ category: 'homework', scheduledDate: '2026-12-11' }),
        item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-11' }),
        item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-11', status: 'done' })
      ]
    })
    const out: any = run('get_schedule', {}, s).result
    expect(out.overdue).toHaveLength(2)
    expect(out.overdue.map((i: any) => i.reschedulable)).toEqual([false, true])
    expect(out.overdue[1].exam_date).toBe(s.exams[0]!.examDate)
    // Independent of the requested range.
    const later: any = run('get_schedule', { from: '2026-12-20', to: '2026-12-21' }, s).result
    expect(later.overdue).toEqual(out.overdue)
  })

  it('get_schedule defaults to today and the 6 days after it', () => {
    const out: any = run('get_schedule', {}).result
    expect(out.days.map((d: any) => d.date)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'])
    const from: any = run('get_schedule', { from: '2026-12-16' }).result
    expect(from.days).toHaveLength(7)
    expect(from.days.at(-1).date).toBe('2026-12-22')
  })

  it('get_schedule exposes what is needed to spot a lighter day', () => {
    const s = snap({ items: [item(), item(), item()], overrides: [{ date: '2026-12-18', dayType: 'vacation', maxSlots: 3 }] })
    const out: any = run('get_schedule', {}, s).result
    expect(out.days[0]).toMatchObject({ date: TODAY, loadMinutes: 120, budgetMinutes: 120 })
    expect(out.days[1]).toMatchObject({ date: '2026-12-15', loadMinutes: 0, budgetMinutes: 120, revision_day: false })
    expect(out.days.find((d: any) => d.date === '2026-12-19')).toMatchObject({ type: 'weekend' })
    expect(out.days.find((d: any) => d.date === '2026-12-18')).toMatchObject({ type: 'vacation' })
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

  it('plans every topic even on loaded days, preferring the lightest day', () => {
    const items = ['2026-12-15', '2026-12-16'].flatMap((d) => [item({ scheduledDate: d }), item({ scheduledDate: d }), item({ scheduledDate: d })])
    const r = run('propose_exam_plan', { subject: 'Bio', title: 'T', exam_date: '2026-12-17', topics: ['a', 'b', 'c', 'd'] }, snap({ items }))
    const out: any = r.result
    expect(out.unscheduled).toBe(0)
    expect(out.scheduled).toBe(5) // 4 topics + the revision task
    const onToday = out.items.filter((i: any) => i.date === TODAY).length
    expect(onToday).toBeGreaterThanOrEqual(3) // today is the only light day
    expect(r.proposal?.intent).toBe('plan_exam')
  })

  it('trims and de-duplicates topics', () => {
    const r = run('propose_exam_plan', { subject: ' Bio ', title: 'T', exam_date: '2026-12-21', topics: [' cells ', 'cells', 'dna'] })
    expect(r.proposal!.payload!.syllabusDraft!.items).toHaveLength(3) // 2 topics + the revision task
    expect(r.proposal!.payload!.syllabusDraft!.subject).toBe('Bio')
  })
})

describe('find_options', () => {
  const s = () =>
    snap({
      exams: [exam()],
      items: [
        item({ category: 'exam_prep', examId: 1, topicOrSection: 'Ch 1', estMinutes: 60 }),
        item({ category: 'exam_prep', examId: 1, topicOrSection: 'Ch 2', estMinutes: 60, scheduledDate: '2026-12-15' })
      ]
    })

  it('gives the model one suggestion in kid words and the student a card', () => {
    const r = run('find_options', { avoid_subject: 'Maths' }, s())
    expect(r.ok).toBe(true)
    expect(r.proposal?.intent).toBe('reshuffle')
    const cards = r.proposal!.payload!.reshuffleOptions!
    expect(cards.length).toBeGreaterThan(0)
    expect(cards.every((c) => c.strategy === 'custom')).toBe(true)
    expect(r.proposal!.payload!.targetItemIds!.length).toBeGreaterThan(0)
    expect((r.result.suggestion as { say: string }).say).toMatch(/today/i)
    expect(cards.length).toBeLessThanOrEqual(2)
    expect((cards[0]!.title as { text: string }).text).not.toMatch(/session|min|\d/)
  })

  it('makes no proposal when nothing has to move', () => {
    const r = run('find_options', { keep_free_dates: ['2027-03-01'] }, snap())
    expect(r.ok).toBe(true)
    expect(r.proposal).toBeUndefined()
  })

  it('tells the model which subjects exist when the subject is unknown', () => {
    expect(run('find_options', { avoid_subject: 'Latin' }, s()).result).toMatchObject({ error: 'unknown_subject', subjects_with_exam_prep: ['Maths'] })
  })
})

describe('find_options mode catch_up', () => {
  it('returns deterministic options and carries them as the proposal', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-19' })], items: [item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-11' })] })
    const r = run('find_options', { mode: 'catch_up' }, s)
    expect(r.proposal?.intent).toBe('reshuffle')
    expect(r.proposal?.targetMode).toBe('behind_schedule')
    expect(r.proposal!.payload!.reshuffleOptions!.length).toBeGreaterThanOrEqual(2)
    expect(r.proposal!.payload!.targetItemIds).toEqual([1])
  })

  it('never moves homework even when asked by id', () => {
    const s = snap({ items: [item({ category: 'homework', scheduledDate: '2026-12-11' })] })
    const r = run('find_options', { mode: 'catch_up', item_ids: [1] }, s)
    expect(r.proposal).toBeUndefined()
    expect((r.result as any).ignored_item_ids).toEqual([1])
  })

  it('has no proposal when nothing is overdue', () => {
    const r = run('find_options', { mode: 'catch_up' })
    expect(r.ok).toBe(true)
    expect(r.proposal).toBeUndefined()
  })
})

describe('find_options modes', () => {
  const overdue = () => snap({ exams: [exam({ examDate: '2026-12-19' })], items: [item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-11' }), item({ category: 'exam_prep', examId: 1 })] })

  it('defaults to replan, also without any arguments', () => {
    const s = overdue()
    const omitted = run('find_options', {}, s)
    expect(omitted).toEqual(run('find_options', { mode: 'replan' }, s))
    expect(omitted.result).not.toHaveProperty('ignored_item_ids')
    const ids = (omitted.proposal?.payload?.reshuffleOptions ?? []).map((o) => o.id)
    expect(ids).not.toContain('fill_next')
    expect(ids).not.toContain('lighten')
  })

  it('catch_up and lighten give their own options and intents', () => {
    const c = run('find_options', { mode: 'catch_up' }, overdue())
    expect(c.proposal?.intent).toBe('reshuffle')
    expect(c.proposal!.payload!.reshuffleOptions!.map((o) => o.id)).toContain('fill_next')
    const l = run('find_options', { mode: 'lighten' }, overdue())
    expect(l.proposal?.intent).toBe('lighten_today')
    expect(l.proposal!.payload!.reshuffleOptions!.map((o) => o.id)).toEqual(['lighten'])
  })

  it('lighten defaults to today', () => {
    const s = overdue()
    expect(run('find_options', { mode: 'lighten' }, s)).toEqual(run('find_options', { mode: 'lighten', date: TODAY }, s))
  })

  it.each([
    [{ mode: 'catch_up', avoid_subject: 'Maths' }, 'replan', 'avoid_subject'],
    [{ mode: 'catch_up', date: TODAY }, 'lighten', 'date'],
    [{ mode: 'lighten', keep_free_dates: [TODAY] }, 'replan', 'keep_free_dates'],
    [{ mode: 'lighten', item_ids: [1] }, 'catch_up', 'item_ids'],
    [{ item_ids: [1] }, 'catch_up', 'item_ids'],
    [{ date: TODAY }, 'lighten', 'date']
  ])('rejects arguments of another mode: %j', (args, owner, field) => {
    const r = run('find_options', args, overdue())
    expect(r.ok).toBe(false)
    expect(r.proposal).toBeUndefined()
    expect(r.result).toMatchObject({ error: 'invalid_arguments' })
    expect(r.result.message).toContain(`${field} belongs to mode "${owner}"`)
  })

  it('rejects an unknown mode', () => {
    expect(run('find_options', { mode: 'panic' }).result).toMatchObject({ error: 'invalid_arguments' })
  })
})

describe('propose_changes: a single add_item', () => {
  const add = (op: object, snapshot = snap()) => run('propose_changes', { changes: [{ op: 'add_item', ...op }] }, snapshot)

  it('accepts homework on a free school day, as the one-item proposal and nothing more', () => {
    const r = add({ date: TODAY, subject: 'Maths', category: 'homework', topic: 'Ex 7' })
    expect(r.proposal).toEqual({ intent: 'add_item', proposedItem: { date: TODAY, subject: 'Maths', category: 'homework', topicOrSection: 'Ex 7', examId: null, estMinutes: 40 } })
    expect(r.result).toMatchObject({ ok: true, item: { date: TODAY, subject: 'Maths', category: 'homework', topic: 'Ex 7', exam_id: null }, note: 'Allowed. Not saved: the student must confirm.' })
  })

  it('accepts homework on a Saturday and on a vacation day, warns about next-day prep on a vacation day', () => {
    const sat = add({ date: '2026-12-19', subject: 'Maths', category: 'homework', topic: 'Ex 7' })
    expect(sat.ok).toBe(true)
    expect(sat.proposal?.intent).toBe('add_item')
    expect(sat.proposal?.proposedItem).toMatchObject({ date: '2026-12-19', category: 'homework' })

    const vacSnap = snap({ overrides: [{ date: '2026-12-19', dayType: 'vacation', maxSlots: 3 }] })
    expect(add({ date: '2026-12-19', subject: 'Maths', category: 'homework', topic: 'Ex 7' }, vacSnap).ok).toBe(true)
    const vac = add({ date: '2026-12-19', subject: 'Maths', category: 'next_day_prep', topic: 'Ex 7' }, vacSnap)
    expect(vac.ok).toBe(true)
    expect(vac.proposal?.intent).toBe('edit_plan')
    expect((vac.result as any).options.find((o: any) => o.needs_override).warnings).toContain('next-day prep is normally not planned on a vacation day')
  })

  it('adds exam_prep with impact; on a heavy day the proposal is still made, with advice and lighter days', () => {
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })], items: [item(), item(), item()] })
    const light = add({ date: '2026-12-15', subject: 'Maths', category: 'exam_prep', topic: 'x' }, s)
    expect(light.proposal?.proposedItem).toMatchObject({ date: '2026-12-15' })
    expect((light.result as any).impact[0]).toMatchObject({ date: '2026-12-15', status: 'ok', minutes_after: 40 })
    expect((light.result as any).advice).toBeUndefined()
    const r = add({ date: TODAY, subject: 'Maths', category: 'exam_prep', topic: 'x' }, s)
    expect(r.proposal?.proposedItem).toMatchObject({ date: TODAY, estMinutes: 40 })
    expect(r.result).toMatchObject({ ok: true })
    expect((r.result as any).advice).toContain('propose_changes')
    expect((r.result as any).advice).not.toContain('propose_item')
    expect((r.result as any).impact[0]).toMatchObject({ status: 'over', minutes_after: 160 })
    expect((r.result as any).lighter_days).toContain('2026-12-15')
    const hw = add({ date: TODAY, subject: 'Maths', category: 'homework', topic: 'x' }, s)
    expect(hw.ok).toBe(true)
    expect((hw.result as any).advice).toBeTruthy()
  })

  it('gives revision sessions the long default, and est_minutes can be set', () => {
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })] })
    const r = add({ date: '2026-12-20', subject: 'Maths', category: 'exam_prep', topic: 'Revise everything' }, s)
    expect(r.proposal?.proposedItem).toMatchObject({ estMinutes: 90 })
    const e = add({ date: '2026-12-20', subject: 'Maths', category: 'exam_prep', topic: 'Decimals', est_minutes: 60 }, s)
    expect(e.proposal?.proposedItem).toMatchObject({ estMinutes: 60 })
  })

  it('proposes a past date with a warning', () => {
    const r = add({ date: '2026-12-10', subject: 'Maths', category: 'homework', topic: 'x' })
    expect(r.proposal?.intent).toBe('edit_plan')
    expect(r.result).toMatchObject({ ok: true, agenda_check: { status: 'needs_override', warnings: ['that day has already passed'] } })
  })

  it('finds the exam for exam_prep and enforces the deadline', () => {
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })] })
    const good = add({ date: '2026-12-20', subject: 'maths', category: 'exam_prep', topic: 'Fractions' }, s)
    expect(good.proposal?.proposedItem).toMatchObject({ examId: 5, date: '2026-12-20' })
    const byId = add({ date: '2026-12-20', subject: 'Math stuff', category: 'exam_prep', exam_id: 5, topic: 'Fractions' }, s)
    expect(byId.proposal?.proposedItem).toMatchObject({ examId: 5 })
    const late = add({ date: '2026-12-21', subject: 'Maths', category: 'exam_prep', topic: 'x' }, s)
    expect(late.proposal?.proposedItem).toBeUndefined()
    expect(late.proposal?.proposedChanges).toEqual([expect.objectContaining({ op: 'add_item', item: expect.objectContaining({ date: '2026-12-21' }) })])
    expect((late.result as any).options.find((o: any) => o.needs_override).warnings).toContain('that is on or after the test')
    const none = add({ date: '2026-12-16', subject: 'Biology', category: 'exam_prep', topic: 'x' }, s).result
    expect(none).toMatchObject({ error: 'exam_missing' })
    expect(none.message).toContain('propose_exam_plan')
  })

  it('stays edit_plan when the engine has to move other work for it', () => {
    const prep = () => item({ category: 'exam_prep', examId: 5, scheduledDate: '2026-12-15' })
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })], items: [prep(), prep(), prep()] })
    const r = add({ date: '2026-12-15', subject: 'Maths', category: 'exam_prep', topic: 'Revise everything' }, s)
    expect(r.proposal?.intent).toBe('edit_plan')
    expect(r.proposal?.proposedItem).toBeUndefined()
    // Only the request is proposed; the engine adds the knock-on moves when the card is built.
    expect(r.proposal!.proposedChanges!.map((c) => c.op)).toEqual(['add_item'])
    expect((r.result as any).agenda_check.status).toBe('fixed')
    expect((r.result as any).agenda_check.also_changes).toHaveLength(3)
  })

  it('stays edit_plan when the add carries notes', () => {
    const r = add({ date: TODAY, subject: 'Maths', category: 'homework', topic: 'Ex 7', notes: 'bring calculator' })
    expect(r.proposal?.intent).toBe('edit_plan')
    expect(r.proposal!.proposedChanges).toEqual([expect.objectContaining({ op: 'add_item', item: expect.objectContaining({ notes: 'bring calculator' }) })])
  })

  it('stays edit_plan when there is more than one op', () => {
    const op = { op: 'add_item', date: TODAY, subject: 'Maths', category: 'homework', topic: 'Ex 7' }
    const r = run('propose_changes', { changes: [op, { ...op, topic: 'Ex 8' }] })
    expect(r.proposal?.intent).toBe('edit_plan')
    expect(r.proposal!.proposedChanges).toHaveLength(2)
  })
})

describe('find_options mode lighten', () => {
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
    const r = run('find_options', { mode: 'lighten', date: TODAY }, s)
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
    const r = executeTool('find_options', { mode: 'lighten', date: TODAY }, { snapshot: loaded(), profile: { ...profile, locale: 'nl' } })
    expect(JSON.stringify(r.proposal!.payload)).toContain('Maak de dag lichter')
  })

  it('proposes nothing when only homework is planned', () => {
    const r = run('find_options', { mode: 'lighten', date: TODAY }, snap({ items: [item(), item()] }))
    expect(r.proposal).toBeUndefined()
    expect((r.result as any).moved).toBe(0)
    expect((r.result as any).note).toContain('only has homework or next_day_prep')
  })

  it('proposes nothing when there is no room anywhere before the exams', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-15' })], items: [item({ category: 'exam_prep', examId: 1 })] })
    expect(run('find_options', { mode: 'lighten', date: TODAY }, s).proposal).toBeUndefined()
  })

  it('rejects past dates', () => {
    expect(run('find_options', { mode: 'lighten', date: '2026-12-01' }).result).toMatchObject({ error: 'in_past' })
  })
})

describe('propose_changes: update_subjects', () => {
  const op = (p: object) => ({ changes: [{ op: 'update_subjects', ...p }] })
  it('adds, removes, and replaces subjects with deduplication', () => {
    const added = run('propose_changes', op({ add: ['Art', 'maths'] }))
    expect(added.ok).toBe(true)
    expect(added.proposal?.intent).toBe('update_subjects')
    expect(added.proposal?.proposedSubjects).toContain('Art')

    const removed = executeTool(
      'propose_changes',
      op({ remove: ['biology'] }),
      { snapshot: snap(), profile: { ...profile, subjects: ['History', 'Biology', 'Maths'] } }
    )
    expect(removed.proposal?.proposedSubjects).toEqual(['History', 'Maths'])

    const replaced = run('propose_changes', op({ replace_all: ['Dutch', 'English', 'dutch'] }))
    expect(replaced.proposal?.proposedSubjects).toEqual(['Dutch', 'English'])
  })

  it('fails when nothing is requested or list would become empty', () => {
    expect(run('propose_changes', op({})).result).toMatchObject({ error: 'nothing_requested' })
    const emptied = executeTool(
      'propose_changes',
      op({ remove: ['Maths'] }),
      { snapshot: snap(), profile: { ...profile, subjects: ['Maths'] } }
    )
    expect(emptied.result).toMatchObject({ error: 'empty_subjects' })
  })

  it('returns exactly the subject card proposal, also when the student did not ask to remove anything', () => {
    const r = executeTool('propose_changes', op({ add: ['Art'] }), { snapshot: snap(), profile, studentSaid: 'i also do art now' })
    expect(r.result).toEqual({ ok: true, subjects: ['Maths', 'Art'], added: ['Art'], removed: [], note: 'Proposed subject list ready. Not saved yet: the student must press Save.' })
    expect(r.proposal).toEqual({ intent: 'update_subjects', proposedSubjects: ['Maths', 'Art'] })
  })

  it('must be the only op in the call', () => {
    const r = run('propose_changes', { changes: [{ op: 'set_day', start_date: '2026-12-16', max_slots: 0 }, { op: 'update_subjects', add: ['Art'] }] })
    expect(r.ok).toBe(false)
    expect(r.result).toMatchObject({ error: 'subjects_must_be_alone', op_index: 1 })
    expect(r.proposal).toBeUndefined()
  })
})

describe('propose_changes', () => {
  const base = () => {
    resetIds()
    return snap({
      exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-21' })],
      items: [
        item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-15', topicOrSection: 'Fractions', notes: 'hard' }),
        item({ category: 'homework', topicOrSection: 'Ex 4' })
      ]
    })
  }

  it('proposes a validated edit_plan with locale summaries', () => {
    const r = run('propose_changes', { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-17' }, { op: 'delete_item', item_id: 2 }] }, base())
    expect(r.ok).toBe(true)
    expect(r.proposal?.intent).toBe('edit_plan')
    expect(r.proposal?.proposedChanges).toEqual([
      { op: 'update_item', summary: 'Change "Fractions": move to 2026-12-17', itemId: 1, patch: { scheduledDate: '2026-12-17' } },
      { op: 'delete_item', summary: 'Remove "Ex 4"', itemId: 2 }
    ])
    const nl = executeTool('propose_changes', { changes: [{ op: 'delete_item', item_id: 2 }] }, { snapshot: base(), profile: { ...profile, locale: 'nl' } })
    expect(nl.proposal?.proposedChanges?.[0]?.summary).toBe('Verwijder "Ex 4"')
  })

  it('proposes what breaks a planning rule, with the warning', () => {
    const late = run('propose_changes', { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-21' }] }, base())
    expect(late.proposal?.proposedChanges).toEqual([expect.objectContaining({ op: 'update_item', itemId: 1, patch: { scheduledDate: '2026-12-21' } })])
    expect((late.result as any).agenda_check.warnings).toContain('that is on or after the test')
    const hw = run('propose_changes', { changes: [{ op: 'update_item', item_id: 2, date: '2026-12-15' }] }, base())
    expect(hw.proposal?.intent).toBe('edit_plan')
    expect(hw.result).toMatchObject({ ok: true, agenda_check: { status: 'needs_override', warnings: ['homework normally stays on its own day'] } })
  })

  it('returns the failing op and reason for what cannot be done, and no proposal', () => {
    expect(run('propose_changes', { changes: [{ op: 'delete_item' }] }, base()).result).toMatchObject({ error: 'missing_field', op_index: 0 })
    expect(run('propose_changes', { changes: [{ op: 'delete_item', item_id: 99 }] }, base()).result).toMatchObject({ error: 'not_found' })
  })

  it('maps rename, exam, day and add ops; exam_prep add finds the exam by subject', () => {
    const r = run('propose_changes', {
      changes: [
        { op: 'rename_subject', from: 'Maths', to: 'Math' },
        { op: 'update_exam', exam_id: 1, exam_date: '2026-12-22', title: 'Big test' },
        { op: 'set_day', start_date: '2026-12-24', day_type: 'vacation' },
        { op: 'add_item', date: '2026-12-16', subject: 'Math', category: 'exam_prep', topic: 'Decimals' },
        { op: 'update_item', item_id: 1, clear_exam: true, category: 'next_day_prep' }
      ]
    }, base())
    expect(r.ok).toBe(true)
    const ch = r.proposal!.proposedChanges!
    expect(ch.map((c) => c.op)).toEqual(['rename_subject', 'update_exam', 'set_day', 'add_item', 'update_item'])
    expect(ch[2]).toMatchObject({ startDate: '2026-12-24', endDate: '2026-12-24', dayType: 'vacation' })
    expect(ch[3]).toMatchObject({ item: { examId: 1, subject: 'Math', category: 'exam_prep' } })
    expect(ch[4]).toMatchObject({ patch: { examId: null, category: 'next_day_prep' } })
  })

  it('add_exam_topics expands to add_item changes with code-assigned dates and reports what does not fit', () => {
    const s = snap({
      exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-16' })],
      items: [item({ category: 'exam_prep', examId: 1, topicOrSection: 'Old', scheduledDate: TODAY, status: 'done' })]
    })
    const r = run('propose_changes', { changes: [{ op: 'add_exam_topics', exam_id: 1, topics: ['a', 'old', 'b', 'c', 'd', 'e', 'f', 'g'] }] }, s)
    const ch = r.proposal!.proposedChanges!
    expect(ch.every((c) => c.op === 'add_item' && c.item.examId === 1 && c.item.date < '2026-12-16' && c.item.date >= TODAY)).toBe(true)
    // No item cap: every new topic gets a date (spread over the lightest days before the exam).
    expect(ch).toHaveLength(7)
    expect((r.result as any).unplaced_topics).toBeUndefined()
    expect((r.result as any).already_in_scope).toEqual([{ exam_id: 1, topic: 'old' }])
  })

  it('add_exam_topics with no allowed day at all is an error, never silently dropped', () => {
    const s = snap({ exams: [exam({ id: 1, examDate: '2026-12-14' })] })
    expect(run('propose_changes', { changes: [{ op: 'add_exam_topics', exam_id: 1, topics: ['a'] }] }, s).result).toMatchObject({ ok: false, error: 'nothing_placeable' })
  })

  it('exposes ids, notes and exam scope in the read tools', () => {
    const s = base()
    const sched: any = run('get_schedule', { from: '2026-12-14', to: '2026-12-15' }, s).result
    expect(sched.days[1].items[0]).toMatchObject({ id: 1, notes: 'hard', exam_id: 1 })
    const ex: any = run('get_exams', {}, s).result
    expect(ex.exams[0].items).toEqual([{ id: 1, date: '2026-12-15', topic: 'Fractions', status: 'pending' }])
  })
})

describe('memory and dynamic ui tools', () => {
  it('save_memory and forget_memory validate ids and emit memoryOp', () => {
    const withMem: StudentProfile = {
      ...profile,
      memories: [{ id: 7, category: 'difficulty', content: 'Finds fractions hard' }]
    }
    const saved = executeTool(
      'save_memory',
      { category: 'preference', content: 'Likes to start with the hardest subject' },
      { snapshot: snap(), profile: withMem }
    )
    expect(saved.ok).toBe(true)
    expect(saved.memoryOp).toEqual({
      kind: 'save',
      category: 'preference',
      content: 'Likes to start with the hardest subject'
    })

    const badReplace = executeTool(
      'save_memory',
      { category: 'difficulty', content: 'Updated', replaces_id: 99 },
      { snapshot: snap(), profile: withMem }
    )
    expect(badReplace.ok).toBe(false)
    expect(badReplace.result).toMatchObject({ error: 'unknown_memory' })

    const forgotten = executeTool('forget_memory', { id: 7 }, { snapshot: snap(), profile: withMem })
    expect(forgotten.ok).toBe(true)
    expect(forgotten.memoryOp).toEqual({ kind: 'forget', id: 7 })
    expect(executeTool('forget_memory', { id: 99 }, { snapshot: snap(), profile: withMem }).ok).toBe(false)
  })

})

