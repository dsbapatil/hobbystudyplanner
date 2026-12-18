import { beforeEach, describe, expect, it } from 'vitest'
import type { ProposedChange, ScheduleSnapshot } from '../../shared/types/planner'
import { checkAgenda } from '../../shared/utils/agenda'
import { summarizeChange } from '../../shared/utils/change-summary'
import { planChanges } from '../../shared/utils/changes'
import { proposedChangeSchema } from '../../shared/utils/changes-schema'
import { displacedByRevision } from '../../shared/utils/exam-plan'
import { fingerprint, planSchedule, propose, type ProposeParams } from '../../shared/utils/engine'
import { findOptions } from '../../shared/utils/replan'
import { autoParkMoves, buildReshuffleOptions, reshuffleTargets } from '../../shared/utils/reshuffle'
import { visibleItemsOn } from '../../shared/utils/rules'
import { findFirstFreeDate, listPlacementDays } from '../../shared/utils/slots'
import { exam, hasKey, item, resetIds, snap, TODAY } from './helpers'

const S = 's'
const ex = exam({ examDate: '2026-12-21' })
const prep = (date: string, p: Parameters<typeof item>[0] = {}) => item({ category: 'exam_prep', examId: 1, scheduledDate: date, ...p })
const rule = (action: 'never' | 'avoid' | 'prefer', condition: string, id = 1) => ({ id, action, condition, remark: `rule ${id}` })
const input = { category: 'exam_prep' as const, examId: 1 }
const add = (date: string, category: 'exam_prep' | 'homework' | 'next_day_prep' = 'exam_prep'): ProposedChange => ({
  op: 'add_item', summary: S, item: { date, subject: 'Maths', category, topicOrSection: 'New', examId: category === 'exam_prep' ? 1 : null }
})
const move = (itemId: number, date: string): ProposedChange => ({ op: 'update_item', summary: S, itemId, patch: { scheduledDate: date } })
const run = (changes: ProposedChange[], s: ScheduleSnapshot, params: ProposeParams = {}) => propose(changes, s, params, { locale: 'en' })

beforeEach(resetIds)

describe('student rules in placement', () => {
  const base = snap({ exams: [ex] })
  it('never excludes the day', () => {
    const s = { ...base, rules: [rule('never', 'day.weekday == "mon" or day.weekday == "tue"')] }
    expect(listPlacementDays(input, s).map((d) => d.date)).not.toContain(TODAY)
    expect(findFirstFreeDate(input, s)).toBe('2026-12-16')
  })
  it('avoid ranks the day worse, prefer ranks it better', () => {
    expect(findFirstFreeDate(input, base)).toBe(TODAY)
    expect(findFirstFreeDate(input, { ...base, rules: [rule('avoid', 'day.weekday == "mon"')] })).toBe('2026-12-15')
    expect(findFirstFreeDate(input, { ...base, rules: [rule('prefer', 'day.weekday == "thu"')] })).toBe('2026-12-17')
  })
  it('matches on the subject of the exam', () => {
    expect(findFirstFreeDate(input, { ...base, rules: [rule('never', 'task.subject == "Maths" and day.weekday == "mon"')] })).toBe('2026-12-15')
    expect(findFirstFreeDate(input, { ...base, rules: [rule('never', 'task.subject == "French" and day.weekday == "mon"')] })).toBe(TODAY)
  })
  it('the replan solver keeps off never days', () => {
    const items = [prep(TODAY), prep('2026-12-15'), prep('2026-12-16')]
    const s = snap({ exams: [ex], items, rules: [rule('never', 'day.weekday == "tue"')] })
    const res = findOptions(s)
    expect(res.options.length).toBeGreaterThan(0)
    for (const o of res.options) {
      expect(o.cascade.find((m) => m.itemId === 2)).toBeDefined()
      expect(o.cascade.every((m) => m.to !== '2026-12-15')).toBe(true)
    }
  })
  it('the replan solver takes avoid into account', () => {
    const blocks = [{ dates: ['2026-12-18'] }]
    const s = snap({ exams: [ex], items: [prep('2026-12-18')] })
    const to = findOptions(s, blocks).options[0]!.cascade[0]!.to!
    const res = findOptions({ ...s, rules: [rule('avoid', `day.date == "${to}"`)] }, blocks)
    expect(res.options[0]!.cascade[0]!.to).not.toBe(to)
  })
  it('a new never rule moves existing prep off the day', () => {
    const before = snap({ exams: [ex], items: [prep('2026-12-18')] })
    const after = { ...before, rules: [rule('never', 'day.weekday == "fri"')] }
    expect(checkAgenda(before, after).repairs).toMatchObject([{ itemId: 1, reason: 'student_rule' }])
    expect(checkAgenda(after, after).repairs).toEqual([])
  })
})

describe('pinned', () => {
  const moved = { ...ex, examDate: '2026-12-16' }
  it('is not moved by checkAgenda', () => {
    const before = snap({ exams: [ex], items: [prep('2026-12-18', { pinned: true }), prep('2026-12-18', { pinned: true, topicOrSection: 'Revision' }), prep('2026-12-18')] })
    expect(checkAgenda(before, { ...before, exams: [moved] }).repairs.map((r) => r.itemId)).toEqual([3])
  })
  it('is not moved by replan or reshuffle, and not auto-parked', () => {
    const items = [prep('2026-12-10', { pinned: true }), prep('2026-12-10'), item({ scheduledDate: '2026-12-10', pinned: true }), item({ scheduledDate: '2026-12-10' })]
    const s = snap({ exams: [ex], items })
    expect(findOptions(s).options.every((o) => o.moves.every((m) => m.itemId !== 1))).toBe(true)
    expect(reshuffleTargets(s).map((i) => i.id)).toEqual([2])
    expect(buildReshuffleOptions(s, { itemIds: [1] })).toEqual([])
    expect(autoParkMoves(s).map((m) => m.itemId)).toEqual([4])
  })
  it('stays visible and unparked on a vacation day; homework stays too', () => {
    const s = snap({ items: [item({ category: 'next_day_prep', pinned: true }), item({ category: 'next_day_prep' }), item()] })
    const r = planChanges([{ op: 'set_day', summary: S, startDate: TODAY, endDate: TODAY, dayType: 'vacation' }], s)
    if (!r.ok) throw new Error(r.error)
    expect(r.snapshot.items.map((i) => i.status)).toEqual(['pending', 'spillover', 'pending'])
    expect(visibleItemsOn(TODAY, r.snapshot).map((i) => i.id)).toEqual([1, 3])
  })
  it('is not displaced by a new revision day', () => {
    const s = snap({ exams: [exam({ id: 2, subject: 'French', examDate: '2026-12-24' })], items: [item({ category: 'exam_prep', examId: 2, subject: 'French', scheduledDate: '2026-12-18', pinned: true })] })
    expect(displacedByRevision('2026-12-18', { subject: 'Maths', title: 'T', examDate: '2026-12-21' }, [], s)).toEqual([])
  })
})

describe('overrides', () => {
  const vacation = { date: '2026-12-16', dayType: 'vacation' as const, maxSlots: 3 }
  const rest = { date: '2026-12-17', dayType: 'school' as const, maxSlots: 0 }
  const s = () => {
    resetIds()
    return snap({ exams: [ex], overrides: [vacation, rest], items: [prep('2026-12-15'), item({ scheduledDate: '2026-12-15' })] })
  }
  const cases: Array<[string, ProposedChange[]]> = [
    ['in_past', [move(1, '2026-12-11')]],
    ['in_past', [add('2026-12-11')]],
    ['homework_fixed', [move(2, '2026-12-18')]],
    ['category_not_allowed', [add('2026-12-16', 'next_day_prep')]],
    ['after_exam_deadline', [move(1, '2026-12-22')]],
    ['no_study_day', [move(1, '2026-12-17')]]
  ]
  it.each(cases)('%s: rejected as is, allowed and pinned with override', (code, changes) => {
    expect(planChanges(changes, s())).toMatchObject({ ok: false, index: 0, error: code })
    expect(planSchedule(changes, s(), {})).toEqual({ ok: false, index: 0, error: 'needs_override' })
    expect(planSchedule(changes, s(), { overrideIndexes: [0] })).toMatchObject({ ok: false, error: 'needs_override' })
    const r = planSchedule(changes, s(), { override: true, overrideIndexes: [0] })
    if (!r.ok) throw new Error(r.error)
    expect(r.plan.violations).toMatchObject([{ index: 0, error: code }])
    expect(r.plan.steps[0]).toMatchObject({ item: { pinned: true } })
  })

  it('homework deleted and re-added elsewhere', () => {
    const changes: ProposedChange[] = [{ op: 'delete_item', summary: S, itemId: 2 }, add('2026-12-18', 'homework')]
    expect(planSchedule(changes, s(), {})).toEqual({ ok: false, index: 1, error: 'needs_override' })
    const r = planSchedule(changes, s(), { override: true, overrideIndexes: [1] })
    expect(r.ok && r.plan.steps[1]).toMatchObject({ kind: 'insert_item', item: { pinned: true } })
  })

  it('a student never rule: ignored without checkRules, needs override when scheduling', () => {
    const base = { ...s(), rules: [rule('never', 'day.weekday == "fri"')] }
    expect(planChanges([move(1, '2026-12-18')], base).ok).toBe(true)
    expect(planSchedule([move(1, '2026-12-18')], base, {})).toEqual({ ok: false, index: 0, error: 'needs_override' })
    const r = planSchedule([move(1, '2026-12-18')], base, { override: true, overrideIndexes: [0] })
    expect(r.ok && r.plan.steps[0]).toMatchObject({ kind: 'update_item', item: { pinned: true } })
  })

  it('only the marked changes may break rules', () => {
    const r = planSchedule([move(1, '2026-12-17'), add('2026-12-11')], s(), { override: true, overrideIndexes: [0] })
    expect(r).toEqual({ ok: false, index: 1, error: 'needs_override' })
  })

  it('does not pin when nothing was broken', () => {
    const r = planSchedule([move(1, '2026-12-18')], s(), { override: true, overrideIndexes: [0] })
    if (!r.ok) throw new Error(r.error)
    expect(r.plan.violations).toEqual([])
    expect((r.plan.steps[0] as { item: { pinned?: boolean } }).item.pinned).toBeFalsy()
  })

  it('not_found and validation are never overridable', () => {
    expect(planSchedule([move(99, '2026-12-18')], s(), { override: true, overrideIndexes: [0] })).toEqual({ ok: false, index: 0, error: 'not_found' })
    const bad: ProposedChange = { op: 'update_item', summary: S, itemId: 1, patch: { topicOrSection: '  ' } }
    expect(planSchedule([bad], s(), { override: true, overrideIndexes: [0] })).toEqual({ ok: false, index: 0, error: 'validation' })
  })

  it('an error that override cannot fix is returned as is', () => {
    const past: ProposedChange = { op: 'add_commitment', summary: S, commitment: { name: 'Swim', minutes: 60, weekday: null, date: '2026-12-01' } }
    expect(planSchedule([past], s(), { override: true, overrideIndexes: [0] })).toEqual({ ok: false, index: 0, error: 'in_past' })
  })

  it('student never rules do not apply to homework', () => {
    const base = { ...s(), rules: [rule('never', 'day.weekday == "fri"')] }
    expect(planSchedule([add('2026-12-18', 'homework')], base, {}).ok).toBe(true)
  })

  it('homework is allowed on a vacation day without override', () => {
    expect(planSchedule([add('2026-12-16', 'homework')], s(), {}).ok).toBe(true)
  })
})

describe('propose', () => {
  it('a harmless request: one clean recommended option', () => {
    const res = run([add('2026-12-15')], snap({ exams: [ex] }))
    expect(res.assessment).toEqual({ status: 'clean' })
    expect(res.options).toEqual([{ id: 'a', recommended: true, changes: [add('2026-12-15')], warnings: [], needsOverride: false, overrideIndexes: [] }])
  })

  it('does not touch the snapshot', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-18')] })
    const copy = structuredClone(s)
    run([{ op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-17' } }], s)
    expect(s).toEqual(copy)
  })

  it('cascade: an earlier test takes its prep along, and every option applies as a whole', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-15'), prep('2026-12-18'), prep('2026-12-19'), prep('2026-12-20', { topicOrSection: 'Revision', estMinutes: 120 })] })
    const res = run([{ op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-18' } }], s)
    expect(res.options.length).toBeGreaterThan(0)
    expect(res.options.length).toBeLessThanOrEqual(3)
    expect(res.options.filter((o) => o.recommended)).toHaveLength(1)
    for (const o of res.options) {
      expect(o.changes[0]).toMatchObject({ op: 'update_exam' })
      expect(o.changes.length).toBeGreaterThan(1)
      const r = planSchedule(o.changes, s, {})
      if (!r.ok) throw new Error(`${o.id}: ${r.error}`)
      expect(r.plan.snapshot.items.every((i) => i.status !== 'pending' || i.scheduledDate < '2026-12-18')).toBe(true)
    }
    expect(new Set(res.options.map((o) => JSON.stringify(o.changes))).size).toBe(res.options.length)
  })

  it('params keep impacted tasks off weekdays', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-18')] })
    const changes: ProposedChange[] = [{ op: 'set_day', summary: S, startDate: '2026-12-18', endDate: '2026-12-18', maxSlots: 0 }]
    const best = run(changes, s, { excludeWeekdays: ['mon', 'tue'] }).options[0]!
    expect(best.recommended).toBe(true)
    const moved = best.changes.find((c) => c.op === 'update_item')
    expect(moved?.op === 'update_item' && moved.patch.scheduledDate).toBeTruthy()
    for (const c of best.changes) if (c.op === 'update_item') expect(['2026-12-14', '2026-12-15']).not.toContain(c.patch.scheduledDate)
  })

  it('params excludeDates and maxMinutesPerDay', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-17' })], items: [prep('2026-12-16')] })
    const changes: ProposedChange[] = [{ op: 'set_day', summary: S, startDate: '2026-12-16', endDate: '2026-12-16', maxSlots: 0 }]
    expect(run(changes, s, { excludeDates: [TODAY] }).options[0]!.changes[1]).toMatchObject({ patch: { scheduledDate: '2026-12-15' } })
    const none = run(changes, s, { maxMinutesPerDay: 30 })
    expect(none.assessment.status).toBe('doesnt_fit')
    expect(none.options[0]!.changes[1]).toMatchObject({ patch: { status: 'spillover' } })
    expect(none.options[0]!.warnings).toContainEqual({ code: 'doesnt_fit', text: { key: 'agenda.warning.doesnt_fit', params: { topic: 'Ex 1' } } })
  })

  it('never moves what was asked for', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-15'), prep('2026-12-16'), prep('2026-12-16'), prep('2026-12-16', { estMinutes: 120 })] })
    const asked = run([move(1, '2026-12-16')], s).options.filter((o) => (o.changes[0] as { patch: { scheduledDate: string } }).patch.scheduledDate === '2026-12-16')
    expect(asked.length).toBeGreaterThan(0)
    for (const o of asked) expect(o.changes.slice(1).some((c) => c.op === 'update_item' && c.itemId === 1)).toBe(false)
  })

  it('a rule-breaking request is offered with a warning, never recommended, next to a valid day', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-15')] })
    const res = run([move(1, '2026-12-22')], s)
    const asked = res.options.find((o) => o.needsOverride)!
    expect(asked).toMatchObject({ recommended: false, overrideIndexes: [0], changes: [move(1, '2026-12-22')] })
    expect(asked.warnings).toContainEqual({ code: 'after_exam_deadline', text: { key: 'error.after_exam_deadline', params: { subject: 'Maths' } } })
  })

  it('breaking a never rule: an alternative on another day is recommended', () => {
    const s = snap({ exams: [ex], rules: [rule('never', 'day.weekday == "fri"')] })
    const res = run([add('2026-12-18')], s)
    expect(res.options).toHaveLength(2)
    expect(res.options[0]).toMatchObject({ id: 'a', recommended: true, needsOverride: false, changes: [{ item: { date: TODAY } }] })
    expect(res.options[1]).toMatchObject({ id: 'b', recommended: false, needsOverride: true, overrideIndexes: [0], warnings: [{ code: 'student_rule', text: { text: 'rule 1' } }] })
    expect(planSchedule(res.options[0]!.changes, s, {}).ok).toBe(true)
  })

  it('only a rule-breaking option exists', () => {
    const res = run([move(1, '2026-12-18')], snap({ items: [item()] }))
    expect(res.assessment.status).toBe('needs_override')
    expect(res.options).toMatchObject([{ recommended: false, needsOverride: true, warnings: [{ code: 'homework_fixed' }] }])
  })

  it('parks an impacted task that a later move would put in breach of a rule, instead of failing', () => {
    const exams = [ex, exam({ id: 2, subject: 'French', examDate: '2026-12-21' })]
    const items = [prep('2026-12-16'), prep('2026-12-16', { examId: 2, subject: 'French' })]
    const s = snap({ exams, items, rules: [rule('never', 'task.subject == "Maths" and day.minutes > 60')] })
    const changes: ProposedChange[] = [{ op: 'set_day', summary: S, startDate: '2026-12-16', endDate: '2026-12-16', maxSlots: 0 }]
    const res = run(changes, s, { excludeDates: ['2026-12-15', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'] })
    expect(res.assessment.status).not.toBe('invalid')
    expect(res.options.length).toBeGreaterThan(0)
    for (const o of res.options) expect(planSchedule(o.changes, s, {}).ok).toBe(true)
  })

  it('parks an impacted task that would put the request itself in breach of a rule', () => {
    const exams = [ex, exam({ id: 2, subject: 'French', examDate: '2026-12-21' })]
    const s = snap({ exams, items: [prep('2026-12-16', { examId: 2, subject: 'French' })], rules: [rule('never', 'task.subject == "Maths" and day.minutes > 60')] })
    const changes: ProposedChange[] = [
      { op: 'add_item', summary: S, item: { date: '2026-12-17', subject: 'Maths', category: 'exam_prep', topicOrSection: 'New', examId: 1, estMinutes: 40 } },
      { op: 'set_day', summary: S, startDate: '2026-12-16', endDate: '2026-12-16', maxSlots: 0 }
    ]
    const res = run(changes, s, { excludeDates: [TODAY, '2026-12-15', '2026-12-18', '2026-12-19', '2026-12-20'] })
    expect(res.options.length).toBeGreaterThan(0)
    for (const o of res.options) {
      expect(o.needsOverride).toBe(false)
      expect(o.changes[2]).toMatchObject({ itemId: 1, patch: { status: 'spillover' } })
      expect(planSchedule(o.changes, s, {}).ok).toBe(true)
    }
  })

  it('nothing valid at all', () => {
    expect(run([move(99, '2026-12-18')], snap())).toEqual({ assessment: { status: 'invalid', error: 'not_found', index: 0 }, options: [] })
  })

  it('impacted changes obey the rules even when the request is overridden', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-18')] })
    const changes: ProposedChange[] = [add('2026-12-11'), { op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-17' } }]
    const o = run(changes, s).options[0]!
    expect(o.overrideIndexes).toEqual([0])
    expect(o.changes.length).toBeGreaterThan(2)
    expect(planSchedule(o.changes, s, { override: true, overrideIndexes: o.overrideIndexes }).ok).toBe(true)
  })
})

describe('rule ops', () => {
  const setRule: ProposedChange = { op: 'set_rule', summary: S, action: 'never', condition: 'day.weekday == "fri"', remark: 'Nothing on Fridays' }
  it('passes the schema and plans an insert', () => {
    expect(proposedChangeSchema.safeParse(setRule).success).toBe(true)
    const r = planChanges([setRule], snap())
    expect(r.ok && r.steps).toEqual([{ kind: 'add_rule', rule: { action: 'never', condition: 'day.weekday == "fri"', remark: 'Nothing on Fridays' } }])
    expect(r.ok && r.snapshot.rules).toHaveLength(1)
  })
  it('rejects a condition that does not parse, also with override', () => {
    const bad = { ...setRule, condition: 'day.weekday = fri' }
    expect(planSchedule([bad], snap(), { override: true, overrideIndexes: [0] })).toEqual({ ok: false, index: 0, error: 'invalid_rule' })
  })
  it('removes only a known rule', () => {
    const s = snap({ rules: [rule('avoid', 'day.subjects > 2', 7)] })
    const remove = (ruleId: number): ProposedChange => ({ op: 'remove_rule', summary: S, ruleId })
    expect(planChanges([remove(7)], s)).toMatchObject({ ok: true, steps: [{ kind: 'delete_rule', id: 7 }] })
    expect(planChanges([remove(8)], s)).toMatchObject({ ok: false, error: 'not_found' })
  })
  it('summaries show the remark, never the expression', () => {
    const s = snap({ rules: [rule('never', 'day.weekday == "fri"', 7)] })
    expect(summarizeChange(setRule, s, 'en')).toBe('New planning rule: Nothing on Fridays')
    expect(summarizeChange(setRule, s, 'nl')).toBe('Nieuwe planregel: Nothing on Fridays')
    expect(summarizeChange({ op: 'remove_rule', ruleId: 7 }, s, 'en')).toBe('Remove the planning rule: rule 7')
  })
  it('proposing a new never rule includes the knock-on moves', () => {
    const res = run([setRule], snap({ exams: [ex], items: [prep('2026-12-18')] }))
    expect(res.assessment.status).toBe('fixed')
    expect(res.options[0]!.changes[1]).toMatchObject({ op: 'update_item', itemId: 1 })
  })
  it('new codes and warnings are translated', () => {
    for (const l of ['en', 'nl'] as const) {
      for (const k of ['error.agenda_changed', 'error.needs_override', 'error.invalid_rule', 'error.student_rule', 'agenda.warning.doesnt_fit', 'agenda.warning.day_too_full']) expect(hasKey(l, k)).toBe(true)
    }
  })
})

describe('fingerprint', () => {
  const s = () => {
    resetIds()
    return snap({ exams: [ex], items: [prep('2026-12-15'), prep('2026-12-16')], rules: [rule('avoid', 'day.subjects > 2')] })
  }
  it('is stable, and independent of row order, notes and colors', () => {
    const base = fingerprint(s())
    expect(fingerprint(s())).toBe(base)
    const other = s()
    other.items.reverse()
    other.items[0]!.notes = 'something'
    other.exams = [{ ...ex, color: '#000' }]
    expect(fingerprint(other)).toBe(base)
  })
  it.each([
    ['item date', (x: ScheduleSnapshot) => { x.items[0]!.scheduledDate = '2026-12-17' }],
    ['status', (x: ScheduleSnapshot) => { x.items[0]!.status = 'done' }],
    ['pinned', (x: ScheduleSnapshot) => { x.items[0]!.pinned = true }],
    ['exam date', (x: ScheduleSnapshot) => { x.exams = [{ ...ex, examDate: '2026-12-22' }] }],
    ['day override', (x: ScheduleSnapshot) => { x.overrides.push({ date: TODAY, dayType: 'vacation', maxSlots: 1 }) }],
    ['commitment', (x: ScheduleSnapshot) => { x.commitments = [{ id: 1, name: 'Swim', minutes: 60, weekday: 2, date: null }] }],
    ['rules', (x: ScheduleSnapshot) => { x.rules = [] }],
    ['defaultSlots', (x: ScheduleSnapshot) => { x.defaultSlots = { school: 2 } }]
  ])('changes with %s', (_name, change) => {
    const other = s()
    change(other)
    expect(fingerprint(other)).not.toBe(fingerprint(s()))
  })
})
