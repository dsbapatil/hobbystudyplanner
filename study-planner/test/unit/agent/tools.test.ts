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
      'get_agenda', 'get_exams', 'get_progress', 'get_topic_notes', 'get_setup', 'load_skill',
      'propose', 'schedule', 'show_screen', 'draft_note',
      'save_memory', 'forget_memory', 'report_issue'
    ])
  })

  it('declarations are generated from the zod schemas', () => {
    const decls = buildFunctionDeclarations()
    expect(decls).toHaveLength(TOOLS.length)
    const plan = decls.find((d) => d.name === 'propose')!
    const schema = plan.parametersJsonSchema as any
    expect(schema.type).toBe('object')
    expect(Object.keys(schema.properties).sort()).toEqual(['changes', 'direct', 'params'])
    expect(schema.required).toEqual(['changes'])
    const exams = decls.find((d) => d.name === 'get_exams')!.parametersJsonSchema as any
    expect(Object.keys(exams.properties).sort()).toEqual(['exam_id', 'subject'])
    expect(exams.required ?? []).toEqual([])
    const schedule = decls.find((d) => d.name === 'get_agenda')!.parametersJsonSchema as any
    expect(schedule.required ?? []).toEqual([])
    expect(JSON.stringify(decls)).not.toContain('$schema')
  })

  it('returns structured errors instead of throwing', () => {
    expect(run('nope', {}).result).toMatchObject({ ok: false, error: 'unknown_tool' })
    const bad = run('get_agenda', { from: 'tomorrow', to: '2026-12-20' })
    expect(bad.ok).toBe(false)
    expect(bad.result).toMatchObject({ ok: false, error: 'invalid_arguments' })
    expect(run('propose', { changes: [] }).result).toMatchObject({ error: 'invalid_arguments' })
  })
})

describe('read tools', () => {
  it('get_agenda lists days, types, load and items', () => {
    const s = snap({ items: [item({ scheduledDate: '2026-12-14' }), item({ scheduledDate: '2026-12-14', status: 'spillover' })] })
    const out: any = run('get_agenda', { from: '2026-12-14', to: '2026-12-20' }, s).result
    expect(out.days).toHaveLength(7)
    expect(out.days[0]).toMatchObject({ date: '2026-12-14', type: 'school', session: 'normal', load_minutes: 40, capacity_minutes: 130, is_revision_day: false })
    expect(out.days[0].tasks[0]).toMatchObject({ est_minutes: 40 })
    expect(out.days[5]).toMatchObject({ date: '2026-12-19', type: 'weekend' })
  })

  it('get_agenda rejects reversed and huge ranges', () => {
    expect(run('get_agenda', { from: '2026-12-20', to: '2026-12-14' }).result).toMatchObject({ error: 'invalid_range' })
    expect(run('get_agenda', { from: '2026-12-01', to: '2027-03-01' }).result).toMatchObject({ error: 'range_too_large' })
  })

  it('get_exams shows only upcoming exams with prep progress', () => {
    const s = snap({
      exams: [exam({ id: 1, examDate: '2026-12-21' }), exam({ id: 2, subject: 'Old', examDate: '2026-12-01' })],
      items: [
        item({ kind: 'exam_prep', examId: 1, status: 'done' }),
        item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-10' }),
        item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-16' })
      ]
    })
    const out: any = run('get_exams', {}, s).result
    expect(out.exams).toHaveLength(1)
    expect(out.exams[0]).toMatchObject({ id: 1, days_left: 7, prep: { total: 3, done: 1, pending: 2, overdue: 1 } })
  })

  it('get_agenda always lists overdue items and flags what can be rescheduled', () => {
    const s = snap({
      exams: [exam()],
      items: [
        item({ kind: 'homework', scheduledDate: '2026-12-11' }),
        item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-11' }),
        item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-11', status: 'done' })
      ]
    })
    const out: any = run('get_agenda', {}, s).result
    expect(out.overdue).toHaveLength(2)
    expect(out.overdue.map((i: any) => i.reschedulable)).toEqual([false, true])
    expect(out.overdue[1].exam_date).toBe(s.exams[0]!.examDate)
    // Independent of the requested range.
    const later: any = run('get_agenda', { from: '2026-12-20', to: '2026-12-21' }, s).result
    expect(later.overdue).toEqual(out.overdue)
  })

  it('get_agenda defaults to today and the 6 days after it', () => {
    const out: any = run('get_agenda', {}).result
    expect(out.days.map((d: any) => d.date)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'])
    const from: any = run('get_agenda', { from: '2026-12-16' }).result
    expect(from.days).toHaveLength(7)
    expect(from.days.at(-1).date).toBe('2026-12-22')
  })

  it('get_agenda exposes what is needed to spot a lighter day', () => {
    const s = snap({ items: [item(), item(), item()], overrides: [{ date: '2026-12-18', dayType: 'vacation', session: 'normal' }] })
    const out: any = run('get_agenda', {}, s).result
    expect(out.days[0]).toMatchObject({ date: TODAY, load_minutes: 120, capacity_minutes: 130 })
    expect(out.days[1]).toMatchObject({ date: '2026-12-15', load_minutes: 0, capacity_minutes: 130, is_revision_day: false })
    expect(out.days.find((d: any) => d.date === '2026-12-19')).toMatchObject({ type: 'weekend' })
    expect(out.days.find((d: any) => d.date === '2026-12-18')).toMatchObject({ type: 'vacation' })
  })
})

describe('propose: a single add_item', () => {
  const add = (op: object, snapshot = snap()) => run('propose', { changes: [{ op: 'add_item', ...op }] }, snapshot)

  it('accepts homework on a free school day, as the one-item proposal and nothing more', () => {
    const r = add({ date: TODAY, subject: 'Maths', kind: 'homework', topic: 'Ex 7' })
    expect(r.proposal).toEqual({ intent: 'add_item', proposedItem: { date: TODAY, subject: 'Maths', kind: 'homework', topicOrSection: 'Ex 7', examId: null, estMinutes: 80 } })
    expect(r.result).toMatchObject({ ok: true, item: { date: TODAY, subject: 'Maths', kind: 'homework', topic: 'Ex 7', exam_id: null }, note: 'Allowed. Not saved: the student must confirm.' })
  })

  it('uses the default minutes per kind (homework 80, exam_prep 40) and rejects a rest day', () => {
    const hw = add({ date: TODAY, subject: 'Maths', kind: 'homework', topic: 'Ex 7' })
    expect(hw.proposal?.proposedItem).toMatchObject({ estMinutes: 80 })
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })] })
    const prep = add({ date: '2026-12-15', subject: 'Maths', kind: 'exam_prep', topic: 'x' }, s)
    expect(prep.proposal?.proposedItem).toMatchObject({ date: '2026-12-15', estMinutes: 40 })
    const restSnap = snap({ overrides: [{ date: '2026-12-19', dayType: 'rest', session: 'normal' }] })
    const onRest = add({ date: '2026-12-19', subject: 'Maths', kind: 'homework', topic: 'x' }, restSnap)
    // Nothing goes on a rest day: the engine proposes another day instead of the requested one.
    expect(JSON.stringify((onRest.result as any).options ?? onRest.result)).not.toContain('2026-12-19')
  })

  it('on a full day the proposal still comes with options (extended session or another day)', () => {
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })], items: [item(), item(), item()] })
    const r = add({ date: TODAY, subject: 'Maths', kind: 'exam_prep', topic: 'x' }, s)
    expect(r.ok).toBe(true)
    expect(r.proposal?.intent).toBe('edit_plan')
    const options = (r.result as any).options
    expect(options.length).toBeGreaterThanOrEqual(2)
    expect(options.filter((o: any) => o.recommended)).toHaveLength(1)
    expect(options.length).toBeLessThanOrEqual(3)
  })

  it('a past date is a hard rule: no proposal', () => {
    const r = add({ date: '2026-12-10', subject: 'Maths', kind: 'homework', topic: 'x' })
    expect(r.ok).toBe(false)
    expect(r.proposal).toBeUndefined()
    expect(r.result).toMatchObject({ error: 'in_past', op_index: 0 })
  })

  it('finds the exam for exam_prep and enforces the deadline', () => {
    const s = snap({ exams: [exam({ id: 5, subject: 'Maths', examDate: '2026-12-21' })] })
    const good = add({ date: '2026-12-20', subject: 'maths', kind: 'exam_prep', topic: 'Fractions' }, s)
    expect(good.proposal?.proposedItem).toMatchObject({ examId: 5, date: '2026-12-20' })
    const byId = add({ date: '2026-12-20', subject: 'Math stuff', kind: 'exam_prep', exam_id: 5, topic: 'Fractions' }, s)
    expect(byId.proposal?.proposedItem).toMatchObject({ examId: 5 })
    const late = add({ date: '2026-12-21', subject: 'Maths', kind: 'exam_prep', topic: 'x' }, s)
    expect(late.proposal).toBeUndefined()
    expect(late.result).toMatchObject({ error: 'after_exam_deadline' })
    const none = add({ date: '2026-12-16', subject: 'Biology', kind: 'exam_prep', topic: 'x' }, s).result
    expect(none).toMatchObject({ error: 'exam_missing' })
    expect(none.message).toContain('add_exam')
  })

  it('stays edit_plan when the add carries notes', () => {
    const r = add({ date: TODAY, subject: 'Maths', kind: 'homework', topic: 'Ex 7', notes: 'bring calculator' })
    expect(r.proposal?.intent).toBe('edit_plan')
    expect(r.proposal!.proposedChanges).toEqual([expect.objectContaining({ op: 'add_item', item: expect.objectContaining({ notes: 'bring calculator' }) })])
  })

  it('stays edit_plan when there is more than one op', () => {
    const op = { op: 'add_item', date: TODAY, subject: 'Maths', kind: 'homework', topic: 'Ex 7' }
    const r = run('propose', { changes: [op, { ...op, topic: 'Ex 8' }] })
    expect(r.proposal?.intent).toBe('edit_plan')
    expect(r.proposal!.proposedChanges).toHaveLength(2)
  })
})

describe('propose: update_subjects', () => {
  const op = (p: object) => ({ changes: [{ op: 'update_subjects', ...p }] })
  it('adds, removes, and replaces subjects with deduplication', () => {
    const added = run('propose', op({ add: ['Art', 'maths'] }))
    expect(added.ok).toBe(true)
    expect(added.proposal?.intent).toBe('update_subjects')
    expect(added.proposal?.proposedSubjects).toContain('Art')

    const removed = executeTool(
      'propose',
      op({ remove: ['biology'] }),
      { snapshot: snap(), profile: { ...profile, subjects: ['History', 'Biology', 'Maths'] } }
    )
    expect(removed.proposal?.proposedSubjects).toEqual(['History', 'Maths'])

    const replaced = run('propose', op({ replace_all: ['Dutch', 'English', 'dutch'] }))
    expect(replaced.proposal?.proposedSubjects).toEqual(['Dutch', 'English'])
  })

  it('fails when nothing is requested or list would become empty', () => {
    expect(run('propose', op({})).result).toMatchObject({ error: 'nothing_requested' })
    const emptied = executeTool(
      'propose',
      op({ remove: ['Maths'] }),
      { snapshot: snap(), profile: { ...profile, subjects: ['Maths'] } }
    )
    expect(emptied.result).toMatchObject({ error: 'empty_subjects' })
  })

  it('returns exactly the subject card proposal, also when the student did not ask to remove anything', () => {
    const r = executeTool('propose', op({ add: ['Art'] }), { snapshot: snap(), profile, studentSaid: 'i also do art now' })
    expect(r.result).toEqual({ ok: true, subjects: ['Maths', 'Art'], added: ['Art'], removed: [], note: 'Proposed subject list ready. Not saved yet: the student must press Save.' })
    expect(r.proposal).toEqual({ intent: 'update_subjects', proposedSubjects: ['Maths', 'Art'] })
  })

  it('must be the only op in the call', () => {
    const r = run('propose', { changes: [{ op: 'set_day', start_date: '2026-12-16', max_slots: 0 }, { op: 'update_subjects', add: ['Art'] }] })
    expect(r.ok).toBe(false)
    expect(r.result).toMatchObject({ error: 'subjects_must_be_alone', op_index: 1 })
    expect(r.proposal).toBeUndefined()
  })
})

describe('propose', () => {
  const base = () => {
    resetIds()
    return snap({
      exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-21' })],
      items: [
        item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-15', topicOrSection: 'Fractions', notes: 'hard' }),
        item({ kind: 'homework', topicOrSection: 'Ex 4' })
      ]
    })
  }

  it('proposes a validated edit_plan with locale summaries', () => {
    const r = run('propose', { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-17' }, { op: 'delete_item', item_id: 2 }] }, base())
    expect(r.ok).toBe(true)
    expect(r.proposal?.intent).toBe('edit_plan')
    expect(r.proposal?.proposedChanges).toEqual([
      { op: 'update_item', summary: 'Change "Fractions": move to 2026-12-17', itemId: 1, patch: { scheduledDate: '2026-12-17' } },
      { op: 'delete_item', summary: 'Remove "Ex 4"', itemId: 2 }
    ])
    const nl = executeTool('propose', { changes: [{ op: 'delete_item', item_id: 2 }] }, { snapshot: base(), profile: { ...profile, locale: 'nl' } })
    expect(nl.proposal?.proposedChanges?.[0]?.summary).toBe('Verwijder "Ex 4"')
  })

  it('hard rules fail with a code and no proposal; there is no override', () => {
    const late = run('propose', { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-21' }] }, base())
    expect(late.ok).toBe(false)
    expect(late.proposal).toBeUndefined()
    expect(late.result).toMatchObject({ error: 'after_exam_deadline', op_index: 0 })
    const hw = run('propose', { changes: [{ op: 'update_item', item_id: 2, date: '2026-12-16' }] }, base())
    expect(hw.ok).toBe(false)
    expect(hw.proposal).toBeUndefined()
    const decls = JSON.stringify(buildFunctionDeclarations().filter((d) => d.name === 'propose' || d.name === 'schedule'))
    expect(decls).not.toMatch(/\boverride\b/)
    expect(decls).not.toMatch(/\bpropose_changes\b/)
  })

  it('returns the failing op and reason for what cannot be done, and no proposal', () => {
    expect(run('propose', { changes: [{ op: 'delete_item' }] }, base()).result).toMatchObject({ error: 'missing_field', op_index: 0 })
    expect(run('propose', { changes: [{ op: 'delete_item', item_id: 99 }] }, base()).result).toMatchObject({ error: 'not_found' })
  })

  it('maps rename, exam, day and add ops; exam_prep add finds the exam by subject', () => {
    const r = run('propose', {
      changes: [
        { op: 'rename_subject', from: 'Maths', to: 'Math' },
        { op: 'update_exam', exam_id: 1, exam_date: '2026-12-22', title: 'Big test' },
        { op: 'set_day', start_date: '2026-12-24', day_type: 'vacation' },
        { op: 'add_item', date: '2026-12-16', subject: 'Math', kind: 'exam_prep', topic: 'Decimals' },
        { op: 'update_item', item_id: 1, clear_exam: true, kind: 'homework' }
      ]
    }, base())
    expect(r.ok).toBe(true)
    const ch = r.proposal!.proposedChanges!
    expect(ch.map((c) => c.op)).toEqual(['rename_subject', 'update_exam', 'set_day', 'add_item', 'update_item'])
    expect(ch[2]).toMatchObject({ startDate: '2026-12-24', endDate: '2026-12-24', dayType: 'vacation' })
    expect(ch[3]).toMatchObject({ item: { examId: 1, subject: 'Math', kind: 'exam_prep' } })
    expect(ch[4]).toMatchObject({ patch: { examId: null, kind: 'homework' } })
  })

  it('add_exam_topics expands to add_item changes with code-assigned dates and reports what does not fit', () => {
    const s = snap({
      exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-16' })],
      items: [item({ kind: 'exam_prep', examId: 1, topicOrSection: 'Old', scheduledDate: TODAY, status: 'done' })]
    })
    const r = run('propose', { changes: [{ op: 'add_exam_topics', exam_id: 1, topics: ['a', 'old', 'b', 'c', 'd', 'e', 'f', 'g'] }] }, s)
    const ch = r.proposal!.proposedChanges!
    expect(ch.every((c) => c.op === 'add_item' && c.item.examId === 1 && c.item.date < '2026-12-16' && c.item.date >= TODAY)).toBe(true)
    // No item cap: every new topic gets a date (spread over the lightest days before the exam).
    expect(ch).toHaveLength(7)
    expect((r.result as any).unplaced_topics).toBeUndefined()
    expect((r.result as any).already_in_scope).toEqual([{ exam_id: 1, topic: 'old' }])
  })

  it('add_exam_topics with no allowed day at all is an error, never silently dropped', () => {
    const s = snap({ exams: [exam({ id: 1, examDate: '2026-12-14' })] })
    expect(run('propose', { changes: [{ op: 'add_exam_topics', exam_id: 1, topics: ['a'] }] }, s).result).toMatchObject({ ok: false, error: 'nothing_placeable' })
  })

  it('exposes ids, notes and exam scope in the read tools', () => {
    const s = base()
    const sched: any = run('get_agenda', { from: '2026-12-14', to: '2026-12-15' }, s).result
    expect(sched.days[1].tasks[0]).toMatchObject({ id: 1, notes: 'hard', exam_id: 1 })
    const ex: any = run('get_exams', {}, s).result
    expect(ex.exams[0].items).toEqual([{ id: 1, date: '2026-12-15', topic: 'Fractions', status: 'pending' }])
  })
})

describe('memory and dynamic ui tools', () => {
  it('save_memory and forget_memory validate ids and emit memoryOp', () => {
    const memories = [{ id: 7, category: 'difficulty' as const, content: 'Finds fractions hard' }]
    const saved = executeTool(
      'save_memory',
      { category: 'preference', content: 'Likes to start with the hardest subject' },
      { snapshot: snap(), profile, memories }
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
      { snapshot: snap(), profile, memories }
    )
    expect(badReplace.ok).toBe(false)
    expect(badReplace.result).toMatchObject({ error: 'unknown_memory' })

    const forgotten = executeTool('forget_memory', { id: 7 }, { snapshot: snap(), profile, memories })
    expect(forgotten.ok).toBe(true)
    expect(forgotten.memoryOp).toEqual({ kind: 'forget', id: 7 })
    expect(executeTool('forget_memory', { id: 99 }, { snapshot: snap(), profile, memories }).ok).toBe(false)
  })

  it('propose accepts set_exam_scope for an existing exam', () => {
    const s = snap({ exams: [exam({ id: 1, subject: 'Maths', title: 'Ch 4', examDate: '2026-12-22' })] })
    const r = run('propose', { changes: [{ op: 'set_exam_scope', exam_id: 1, topics: ['4.1 Linear', '4.2 Slope'] }] }, s)
    expect(r.ok).toBe(true)
    expect(r.proposal?.proposedChanges).toEqual([
      { op: 'set_exam_scope', summary: 'Update topics for "Ch 4" (2 to plan)', examId: 1, topics: ['4.1 Linear', '4.2 Slope'] }
    ])
  })

})

