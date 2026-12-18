import { beforeEach, describe, expect, it } from 'vitest'
import type { ProposedChange, ScheduleSnapshot } from '../../shared/types/planner'
import { checkAgenda } from '../../shared/utils/agenda'
import { summarizeChange } from '../../shared/utils/change-summary'
import { planChanges } from '../../shared/utils/changes'
import { proposedChangeSchema } from '../../shared/utils/changes-schema'
import { displacedByRevision } from '../../shared/utils/exam-plan'
import { fingerprint, planSchedule, propose, type ProposeParams } from '../../shared/utils/engine'
import { findOptions } from '../../shared/utils/replan'
import { autoParkMoves, reshuffleTargets } from '../../shared/utils/reshuffle'
import { visibleItemsOn } from '../../shared/utils/rules'
import { findFirstFreeDate, listPlacementDays } from '../../shared/utils/slots'
import { exam, hasKey, item, resetIds, snap, TODAY } from './helpers'

const S = 's'
const ex = exam({ examDate: '2026-12-21' })
const prep = (date: string, p: Parameters<typeof item>[0] = {}) => item({ kind: 'exam_prep', examId: 1, scheduledDate: date, ...p })
const rule = (action: 'never' | 'avoid' | 'prefer', condition: string, id = 1) => ({ id, action, condition, remark: `rule ${id}` })
const input = { kind: 'exam_prep' as const, examId: 1 }
const add = (date: string, kind: 'exam_prep' | 'homework' | 'vocab' | 'revision' = 'exam_prep'): ProposedChange => ({
  op: 'add_item', summary: S, item: { date, subject: 'Maths', kind, topicOrSection: 'New', examId: kind === 'exam_prep' || kind === 'revision' ? 1 : null }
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

describe('hard rules vs soft rules (no override, no pinning)', () => {
  const vacation = { date: '2026-12-16', dayType: 'vacation' as const, session: 'normal' as const }
  const rest = { date: '2026-12-17', dayType: 'rest' as const, session: 'normal' as const }
  const s = () => {
    resetIds()
    return snap({ exams: [ex], overrides: [vacation, rest], items: [prep('2026-12-15'), item({ scheduledDate: '2026-12-15' })] })
  }
  const hardCases: Array<[string, ProposedChange[]]> = [
    ['in_past', [move(1, '2026-12-11')]],
    ['in_past', [add('2026-12-11')]],
    ['homework_window', [move(2, '2026-12-18')]],
    ['after_exam_deadline', [move(1, '2026-12-22')]],
    ['revision_day_only', [add('2026-12-18', 'revision')]]
  ]
  it.each(hardCases)('hard rule %s is always rejected, even with direct: true', (code, changes) => {
    expect(planChanges(changes, s())).toMatchObject({ ok: false, index: 0, error: code })
    expect(planSchedule(changes, s(), { direct: true })).toEqual({ ok: false, index: 0, error: code })
  })

  it('soft rules (rest day, student never rule) are enforced by engine, bypassed by direct: true', () => {
    const base = { ...s(), rules: [rule('never', 'day.weekday == "fri"')] }
    expect(planSchedule([move(1, '2026-12-17')], base, {})).toEqual({ ok: false, index: 0, error: 'no_study_day' })
    expect(planSchedule([move(1, '2026-12-17')], base, { direct: true }).ok).toBe(true)
    expect(planSchedule([move(1, '2026-12-18')], base, {})).toEqual({ ok: false, index: 0, error: 'student_rule' })
    expect(planSchedule([move(1, '2026-12-18')], base, { direct: true }).ok).toBe(true)
  })

  it('not_found and validation are always rejected', () => {
    expect(planSchedule([move(99, '2026-12-18')], s(), { direct: true })).toEqual({ ok: false, index: 0, error: 'not_found' })
    const bad: ProposedChange = { op: 'update_item', summary: S, itemId: 1, patch: { topicOrSection: '  ' } }
    expect(planSchedule([bad], s(), { direct: true })).toEqual({ ok: false, index: 0, error: 'validation' })
  })

  it('homework is allowed on a vacation day', () => {
    expect(planSchedule([add('2026-12-16', 'homework')], s(), {}).ok).toBe(true)
  })
})

describe('propose', () => {
  it('vocab practice on a day that becomes a rest day is cancelled in every option, never moved', () => {
    const vocab = (date: string) => prep(date, { topicOrSection: 'Vocab practice', estMinutes: 15 })
    const s = snap({ exams: [ex], items: [prep('2026-12-15', { topicOrSection: 'Ch 1' }), vocab('2026-12-15'), vocab('2026-12-16'), prep('2026-12-17')] })
    const res = run([{ op: 'set_day', summary: S, startDate: '2026-12-15', endDate: '2026-12-16', dayType: 'rest' }], s)
    expect(res.options.length).toBeGreaterThan(0)
    for (const o of res.options) {
      const vocabIds = [2, 3]
      expect(o.changes.filter((c) => c.op === 'update_item' && vocabIds.includes(c.itemId))).toEqual([])
      expect(o.changes.filter((c) => c.op === 'delete_item').map((c) => (c as { itemId: number }).itemId).sort()).toEqual(vocabIds)
      expect(o.changes).toContainEqual(expect.objectContaining({ op: 'update_item', itemId: 1 }))
    }
  })

  it('a harmless request: one clean recommended option with CONFIRM status', () => {
    const res = run([add('2026-12-15')], snap({ exams: [ex] }))
    expect(res.status).toBe('CONFIRM')
    expect(res.assessment).toEqual({ status: 'clean' })
    expect(res.options).toHaveLength(1)
    expect(res.options[0]).toMatchObject({ id: 'a', recommended: true, changes: [add('2026-12-15')], warnings: [] })
  })

  it('does not touch the snapshot', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-18')] })
    const copy = structuredClone(s)
    run([{ op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-17' } }], s)
    expect(s).toEqual(copy)
  })

  it('cascade: an earlier test takes its prep along, and every option applies as a whole', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-15'), prep('2026-12-18'), prep('2026-12-19'), item({ kind: 'revision', examId: 1, scheduledDate: '2026-12-20', topicOrSection: 'Revision', estMinutes: 80 })] })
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
    const changes: ProposedChange[] = [{ op: 'set_day', summary: S, startDate: '2026-12-18', endDate: '2026-12-18', dayType: 'rest' }]
    const best = run(changes, s, { excludeWeekdays: ['mon', 'tue'] }).options[0]!
    expect(best.recommended).toBe(true)
    const moved = best.changes.find((c) => c.op === 'update_item')
    expect(moved?.op === 'update_item' && moved.patch.scheduledDate).toBeTruthy()
    for (const c of best.changes) if (c.op === 'update_item') expect(['2026-12-14', '2026-12-15']).not.toContain(c.patch.scheduledDate)
  })

  it('params excludeDates and maxMinutesPerDay', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-17' })], items: [prep('2026-12-16')] })
    const changes: ProposedChange[] = [{ op: 'set_day', summary: S, startDate: '2026-12-16', endDate: '2026-12-16', dayType: 'rest' }]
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

  it('a hard-rule-breaking request is BLOCKED', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-15')] })
    const res = run([move(1, '2026-12-22')], s)
    expect(res.status).toBe('BLOCKED')
    expect(res.assessment.error).toBe('after_exam_deadline')
    expect(res.options).toEqual([])
  })

  it('breaking a soft never rule offers an alternative on another allowed day', () => {
    const s = snap({ exams: [ex], rules: [rule('never', 'day.weekday == "fri"')] })
    const res = run([add('2026-12-18')], s)
    expect(res.status).toBe('OPTIONS')
    expect(res.options).toHaveLength(1)
    expect(res.options[0]).toMatchObject({ id: 'a', recommended: true, changes: [{ item: { date: TODAY } }] })
    expect(planSchedule(res.options[0]!.changes, s, {}).ok).toBe(true)
  })

  it('parks an impacted task that a later move would put in breach of a rule, instead of failing', () => {
    const exams = [ex, exam({ id: 2, subject: 'French', examDate: '2026-12-21' })]
    const items = [prep('2026-12-16'), prep('2026-12-16', { examId: 2, subject: 'French' })]
    const s = snap({ exams, items, rules: [rule('never', 'task.subject == "Maths" and day.minutes > 60')] })
    const changes: ProposedChange[] = [{ op: 'set_day', summary: S, startDate: '2026-12-16', endDate: '2026-12-16', dayType: 'rest' }]
    const res = run(changes, s, { excludeDates: ['2026-12-15', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'] })
    expect(res.assessment.status).not.toBe('invalid')
    expect(res.options.length).toBeGreaterThan(0)
    for (const o of res.options) expect(planSchedule(o.changes, s, {}).ok).toBe(true)
  })

  it('parks an impacted task that would put the request itself in breach of a rule', () => {
    const exams = [ex, exam({ id: 2, subject: 'French', examDate: '2026-12-21' })]
    const s = snap({ exams, items: [prep('2026-12-16', { examId: 2, subject: 'French' })], rules: [rule('never', 'task.subject == "Maths" and day.minutes > 60')] })
    const changes: ProposedChange[] = [
      { op: 'add_item', summary: S, item: { date: '2026-12-17', subject: 'Maths', kind: 'exam_prep', topicOrSection: 'New', examId: 1, estMinutes: 40 } },
      { op: 'set_day', summary: S, startDate: '2026-12-16', endDate: '2026-12-16', dayType: 'rest' }
    ]
    const res = run(changes, s, { excludeDates: [TODAY, '2026-12-15', '2026-12-18', '2026-12-19', '2026-12-20'] })
    expect(res.options.length).toBeGreaterThan(0)
    for (const o of res.options) {
      expect(o.changes[2]).toMatchObject({ itemId: 1, patch: { status: 'spillover' } })
      expect(planSchedule(o.changes, s, {}).ok).toBe(true)
    }
  })

  it('nothing valid at all', () => {
    expect(run([move(99, '2026-12-18')], snap())).toMatchObject({ status: 'BLOCKED', assessment: { status: 'invalid', error: 'not_found', index: 0 }, options: [] })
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
  it('rejects a condition that does not parse', () => {
    const bad = { ...setRule, condition: 'day.weekday = fri' }
    expect(planSchedule([bad], snap(), { direct: true })).toEqual({ ok: false, index: 0, error: 'invalid_rule' })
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
      for (const k of ['error.agenda_changed', 'error.homework_window', 'error.revision_day_only', 'error.task_too_long', 'error.invalid_rule', 'error.student_rule', 'agenda.warning.doesnt_fit', 'agenda.warning.day_too_full', 'agenda.warning.uses_extended', 'agenda.warning.uses_max']) expect(hasKey(l, k)).toBe(true)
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
    ['kind', (x: ScheduleSnapshot) => { x.items[0]!.kind = 'homework' }],
    ['exam date', (x: ScheduleSnapshot) => { x.exams = [{ ...ex, examDate: '2026-12-22' }] }],
    ['day override', (x: ScheduleSnapshot) => { x.overrides.push({ date: TODAY, dayType: 'vacation', session: 'normal' }) }],
    ['commitment', (x: ScheduleSnapshot) => { x.commitments = [{ id: 1, name: 'Swim', minutes: 60, weekday: 2, date: null }] }],
    ['rules', (x: ScheduleSnapshot) => { x.rules = [] }],
    ['settings', (x: ScheduleSnapshot) => { x.settings = { schoolSessionMinutes: 100 } }],
    ['vocabLanguages', (x: ScheduleSnapshot) => { x.vocabLanguages = ['English'] }]
  ])('changes with %s', (_name, change) => {
    const other = s()
    change(other)
    expect(fingerprint(other)).not.toBe(fingerprint(s()))
  })
})
