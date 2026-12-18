import { beforeEach, describe, expect, it } from 'vitest'
import type { ItemMove, ProposedChange, ScheduleSnapshot } from '../../shared/types/planner'
import { planChanges } from '../../shared/utils/changes'
import { propose } from '../../shared/utils/engine'
import { checkExamPlanRules, checkReshuffleRules, pickSilentOption } from '../../shared/utils/hand-edit'
import { exam, hasKey, item, resetIds, snap, TODAY } from './helpers'

const ex = exam({ examDate: '2026-12-21' })
const prep = (date: string, p: Parameters<typeof item>[0] = {}) => item({ category: 'exam_prep', examId: 1, scheduledDate: date, ...p })
const never = (condition: string) => [{ id: 1, action: 'never' as const, condition, remark: 'No Fridays' }]
const move = (itemId: number, date: string): ProposedChange => ({ op: 'update_item', summary: 's', itemId, patch: { scheduledDate: date } })
const run = (changes: ProposedChange[], s: ScheduleSnapshot) => propose(changes, s, {}, { locale: 'en' })
const silent = (changes: ProposedChange[], s: ScheduleSnapshot) => pickSilentOption(changes, run(changes, s))
const FRI = '2026-12-18'
const friday = never('day.weekday == "fri"')

beforeEach(resetIds)

describe('pickSilentOption: save without asking, or show the card', () => {
  it('a move that touches nothing else is saved straight away', () => {
    expect(silent([move(1, '2026-12-16')], snap({ exams: [ex], items: [prep(TODAY)] }))).not.toBeNull()
  })
  it('an ordinary add and a delete are saved straight away', () => {
    const s = snap({ exams: [ex], items: [prep(TODAY)] })
    expect(silent([{ op: 'add_item', summary: 's', item: { date: TODAY, subject: 'French', category: 'homework', topicOrSection: 'Words', examId: null } }], s)).not.toBeNull()
    expect(silent([{ op: 'delete_item', summary: 's', itemId: 1 }], s)).not.toBeNull()
  })
  it('does not care about summaries or key order', () => {
    const requested = [move(1, '2026-12-16')]
    const result = run(requested, snap({ exams: [ex], items: [prep(TODAY)] }))
    result.options[0]!.changes = [{ patch: { scheduledDate: '2026-12-16' }, itemId: 1, summary: 'other', op: 'update_item' }]
    expect(pickSilentOption(requested, result)).not.toBeNull()
  })
  it('a student never rule asks, with an override option', () => {
    const s = snap({ exams: [ex], items: [prep(TODAY)], rules: friday })
    const changes = [move(1, FRI)]
    const result = run(changes, s)
    expect(pickSilentOption(changes, result)).toBeNull()
    expect(result.options.some((o) => o.needsOverride)).toBe(true)
  })
  it('a planning rule (on the test day) asks', () => {
    expect(silent([move(1, '2026-12-21')], snap({ exams: [ex], items: [prep(TODAY)] }))).toBeNull()
  })
  it('knock-on moves ask', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-17')] })
    const changes: ProposedChange[] = [{ op: 'update_exam', summary: 's', examId: 1, patch: { examDate: '2026-12-16' } }]
    expect(run(changes, s).options[0]!.changes.length).toBeGreaterThan(1)
    expect(silent(changes, s)).toBeNull()
  })
  it('an exam rename touches nothing and is saved straight away', () => {
    expect(silent([{ op: 'update_exam', summary: 's', examId: 1, patch: { title: 'Chapter 5' } }], snap({ exams: [ex] }))).not.toBeNull()
  })
  it('never saves an option that differs from what was asked, even a clean one', () => {
    const requested = [move(1, FRI)]
    const other = run([move(1, '2026-12-16')], snap({ exams: [ex], items: [prep(TODAY)] }))
    expect(pickSilentOption(requested, other)).toBeNull()
  })
  it('a warning asks', () => {
    const requested = [move(1, '2026-12-16')]
    const result = run(requested, snap({ exams: [ex], items: [prep(TODAY)] }))
    result.options[0]!.warnings.push({ code: 'day_too_full', text: { key: 'agenda.warning.day_too_full' } })
    expect(pickSilentOption(requested, result)).toBeNull()
  })
  it('an impossible request has nothing to save', () => {
    expect(silent([move(999, TODAY)], snap())).toBeNull()
  })
  it('a holiday that sets next-day prep aside asks, and says so', () => {
    const s = snap({ items: [item({ category: 'next_day_prep', scheduledDate: '2026-12-16' })] })
    const changes: ProposedChange[] = [{ op: 'set_day', summary: 's', startDate: '2026-12-16', endDate: '2026-12-16', dayType: 'vacation' }]
    const result = run(changes, s)
    expect(result.options[0]!.warnings.some((w) => hasKey(w.text, 'agenda.warning.prep_parked'))).toBe(true)
    expect(pickSilentOption(changes, result)).toBeNull()
  })
  it('a holiday on an empty day is saved straight away', () => {
    expect(silent([{ op: 'set_day', summary: 's', startDate: '2026-12-16', endDate: '2026-12-16', dayType: 'vacation' }], snap())).not.toBeNull()
  })
})

describe('renaming into a student rule', () => {
  const rules = never('task.topic == "Essay"')
  const rename: ProposedChange = { op: 'update_item', summary: 's', itemId: 1, patch: { topicOrSection: 'Essay' } }
  it('is refused without an override', () => {
    expect(planChanges([rename], snap({ exams: [ex], items: [prep(TODAY)], rules }), { checkRules: true })).toMatchObject({ ok: false, error: 'student_rule' })
  })
  it('does not judge a task again that already broke the rule', () => {
    const s = snap({ exams: [ex], items: [prep(FRI)], rules: friday })
    expect(planChanges([rename], s, { checkRules: true }).ok).toBe(true)
  })
})

describe('taking a task off the Later list (items PATCH)', () => {
  it('is refused when it lands on a never day', () => {
    const s = snap({ exams: [ex], items: [prep(FRI, { status: 'spillover' })], rules: friday })
    expect(planChanges([{ op: 'update_item', summary: '', itemId: 1, patch: { status: 'pending' } }], s, { checkRules: true })).toMatchObject({ ok: false, error: 'student_rule' })
  })
  it('ticking done is not affected by rules', () => {
    const s = snap({ exams: [ex], items: [prep(FRI)], rules: friday })
    expect(planChanges([{ op: 'update_item', summary: '', itemId: 1, patch: { status: 'done' } }], s, { checkRules: true }).ok).toBe(true)
  })
})

describe('checkReshuffleRules', () => {
  const s = () => snap({ exams: [ex], items: [prep(TODAY), prep(TODAY)], rules: friday })
  it('flags the moves that land on a never day', () => {
    const moves: ItemMove[] = [{ itemId: 1, newDate: FRI, newStatus: 'pending' }, { itemId: 2, newDate: '2026-12-16', newStatus: 'pending' }]
    const res = checkReshuffleRules(moves, s())
    expect(res.itemIds).toEqual([1])
    expect(res.warnings).toEqual([{ code: 'student_rule', text: { text: 'No Fridays' } }])
  })
  it('parking is always fine', () => {
    expect(checkReshuffleRules([{ itemId: 1, newStatus: 'spillover' }], s()).itemIds).toEqual([])
  })
  it('no rules, no conflicts', () => {
    expect(checkReshuffleRules([{ itemId: 1, newDate: FRI, newStatus: 'pending' }], { ...s(), rules: [] }).warnings).toEqual([])
  })
})

describe('checkExamPlanRules', () => {
  const plan = { subject: 'French', title: 'Unit 2', examDate: '2026-12-23' }
  const row = (topicOrSection: string, scheduledDate: string | null) => ({ topicOrSection, scheduledDate })
  it('flags new rows on a never day', () => {
    const res = checkExamPlanRules({ ...plan, items: [row('A', '2026-12-16'), row('B', FRI)] }, snap({ rules: friday }))
    expect(res.itemIds).toEqual([-2])
    expect(res.warnings).toHaveLength(1)
  })
  it('flags a displaced move onto a never day', () => {
    const s = snap({ exams: [ex], items: [prep(TODAY)], rules: friday })
    const res = checkExamPlanRules({ ...plan, items: [row('A', '2026-12-16')], moves: [{ itemId: 1, toDate: FRI }] }, s)
    expect(res.moves).toEqual([{ id: 1, date: FRI }])
    expect(res.itemIds).toEqual([1])
  })
  it('drops rows and moves that break the placement rules, as before', () => {
    const s = snap({ exams: [ex], items: [prep(TODAY)] })
    const res = checkExamPlanRules({ ...plan, items: [row('A', '2026-12-23'), row('B', null), row('C', '2026-12-16')], moves: [{ itemId: 1, toDate: '2026-12-21' }, { itemId: 99, toDate: TODAY }] }, s)
    expect(res.kept.map((k) => k.topicOrSection)).toEqual(['C'])
    expect(res.droppedTopics).toEqual(['A', 'B'])
    expect(res.moves).toEqual([])
    expect(res.itemIds).toEqual([])
  })
  it('matches rules on the new subject', () => {
    const res = checkExamPlanRules({ ...plan, items: [row('A', '2026-12-16')] }, snap({ rules: never('task.subject == "French"') }))
    expect(res.itemIds).toEqual([-1])
  })
})

describe('vocab practice', () => {
  it('a hand move onto a day that already has that language’s vocab is silent', () => {
    const v = (date: string) => prep(date, { topicOrSection: 'Vocab practice', estMinutes: 15 })
    const s = snap({ exams: [ex], items: [v(TODAY), v('2026-12-15')] })
    expect(silent([move(s.items[1]!.id, TODAY)], s)).not.toBeNull()
  })
})
