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
      'get_schedule', 'get_exams', 'get_exam_scope', 'get_subject_details', 'get_progress', 'get_item_notes', 'get_overdue', 'find_free_slots',
      'propose_exam_plan', 'propose_reshuffle', 'propose_item', 'propose_lighten_day', 'propose_update_subjects', 'propose_changes',
      'save_memory', 'forget_memory', 'report_issue', 'show_widget', 'load_skill'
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

  it('adds exam_prep with impact; on a heavy day the proposal is still made, with advice and lighter days', () => {
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })], items: [item(), item(), item()] })
    const light = run('propose_item', { date: '2026-12-15', subject: 'Maths', category: 'exam_prep', topic: 'x' }, s)
    expect(light.proposal?.proposedItem).toMatchObject({ date: '2026-12-15' })
    expect((light.result as any).impact[0]).toMatchObject({ date: '2026-12-15', status: 'ok', minutes_after: 40 })
    const r = run('propose_item', { date: TODAY, subject: 'Maths', category: 'exam_prep', topic: 'x' }, s)
    expect(r.proposal?.proposedItem).toMatchObject({ date: TODAY, estMinutes: 40 })
    expect(r.result).toMatchObject({ ok: true })
    expect((r.result as any).advice).toBeTruthy()
    expect((r.result as any).impact[0]).toMatchObject({ status: 'over', minutes_after: 160 })
    expect((r.result as any).lighter_days).toContain('2026-12-15')
    const hw = run('propose_item', { date: TODAY, subject: 'Maths', category: 'homework', topic: 'x' }, s)
    expect(hw.ok).toBe(true)
    expect((hw.result as any).advice).toBeTruthy()
  })

  it('gives revision sessions the long default, and est_minutes can be set', () => {
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })] })
    const r = run('propose_item', { date: '2026-12-20', subject: 'Maths', category: 'exam_prep', topic: 'Revise everything' }, s)
    expect(r.proposal?.proposedItem).toMatchObject({ estMinutes: 120 })
    const e = run('propose_item', { date: '2026-12-20', subject: 'Maths', category: 'exam_prep', topic: 'Decimals', est_minutes: 60 }, s)
    expect(e.proposal?.proposedItem).toMatchObject({ estMinutes: 60 })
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

describe('propose_update_subjects', () => {
  it('adds, removes, and replaces subjects with deduplication', () => {
    const added = run('propose_update_subjects', { add: ['Art', 'maths'] })
    expect(added.ok).toBe(true)
    expect(added.proposal?.intent).toBe('update_subjects')
    expect(added.proposal?.proposedSubjects).toContain('Art')

    const removed = executeTool(
      'propose_update_subjects',
      { remove: ['biology'] },
      { snapshot: snap(), profile: { ...profile, subjects: ['History', 'Biology', 'Maths'] } }
    )
    expect(removed.proposal?.proposedSubjects).toEqual(['History', 'Maths'])

    const replaced = run('propose_update_subjects', { replace_all: ['Dutch', 'English', 'dutch'] })
    expect(replaced.proposal?.proposedSubjects).toEqual(['Dutch', 'English'])
  })

  it('fails when nothing is requested or list would become empty', () => {
    expect(run('propose_update_subjects', {}).result).toMatchObject({ error: 'nothing_requested' })
    const emptied = executeTool(
      'propose_update_subjects',
      { remove: ['Maths'] },
      { snapshot: snap(), profile: { ...profile, subjects: ['Maths'] } }
    )
    expect(emptied.result).toMatchObject({ error: 'empty_subjects' })
  })
})

describe('show_widget', () => {
  it('only accepts the agent modes', () => {
    expect(run('show_widget', { mode: 'behind_schedule' }).widgetMode).toBe('behind_schedule')
    expect(run('show_widget', { mode: 'day_complete' }).result).toMatchObject({ error: 'invalid_arguments' })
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

  it('returns the failing op, reason and alternative, and no proposal', () => {
    const r = run('propose_changes', { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-21' }] }, base())
    expect(r.proposal).toBeUndefined()
    expect(r.result).toMatchObject({ ok: false, error: 'after_exam_deadline', op_index: 0 })
    expect(run('propose_changes', { changes: [{ op: 'update_item', item_id: 2, date: '2026-12-15' }] }, base()).result).toMatchObject({ error: 'homework_fixed' })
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
      { category: 'preference', content: '1.5h weekdays, 3h weekends', default_slots: { school: 2, weekend: 4 } },
      { snapshot: snap(), profile: withMem }
    )
    expect(saved.ok).toBe(true)
    expect(saved.memoryOp).toEqual({
      kind: 'save',
      category: 'preference',
      content: '1.5h weekdays, 3h weekends',
      defaultSlots: { school: 2, weekend: 4 }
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

  it('show_widget supports spotlighting an exam or subject on the calendar', () => {
    const s = snap({ exams: [exam({ id: 5, subject: 'Biology', examDate: '2026-12-22' })] })
    const out = run('show_widget', { view: 'calendar', exam_id: 5, subject: 'Biology', focus_date: '2026-12-16' }, s)
    expect(out.ok).toBe(true)
    expect(out.uiAction).toEqual({ view: 'calendar', examId: 5, subject: 'Biology', focusDate: '2026-12-16' })
    expect(run('show_widget', { exam_id: 999 }, s).ok).toBe(false)
  })
})

