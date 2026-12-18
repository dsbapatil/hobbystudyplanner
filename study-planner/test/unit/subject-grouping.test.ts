import { beforeEach, describe, expect, it } from 'vitest'
import type { IsoDate, ScheduleSnapshot, StudyItem } from '../../shared/types/planner'
import { checkAgenda } from '../../shared/utils/agenda'
import { buildContext, validateCondition } from '../../shared/utils/agenda-rules'
import { companyFor, occupantsOn } from '../../shared/utils/day-score'
import { groupBySubject } from '../../shared/utils/checklist'
import { distributeTopics } from '../../shared/utils/exam-plan'
import { validateAiPlan } from '../../shared/utils/exam-plan-ai'
import { findOptions } from '../../shared/utils/replan'
import { findFirstFreeDate } from '../../shared/utils/slots'
import { exam, item, resetIds, snap, TODAY } from './helpers'

// Maths test on Monday the 28th, French on Wednesday the 30th.
const maths = exam({ id: 1, subject: 'Maths', examDate: '2026-12-28' })
const french = exam({ id: 2, subject: 'French', examDate: '2026-12-30' })
const prep = (date: IsoDate, p: Partial<StudyItem> = {}) => item({ kind: 'exam_prep', examId: 1, subject: 'Maths', scheduledDate: date, ...p })
const frenchPrep = { examId: 2, subject: 'French' }
const input = { kind: 'exam_prep' as const, examId: 2 }
const draft = { subject: 'French', title: 'T', examDate: '2026-12-30' }
const with_ = (items: StudyItem[], rest: Partial<ScheduleSnapshot> = {}) => snap({ exams: [maths, french], items, ...rest })
const task = { subject: 'French', topic: 'Verbs', kind: 'exam_prep' as const, minutes: 40, date: TODAY, examId: 2 }

const mixesExamSubjects = (t: typeof task, date: IsoDate, s: ScheduleSnapshot) => companyFor(t, occupantsOn(date, s)).mixed

beforeEach(resetIds)

describe('day.exam_subjects', () => {
  it('counts distinct subjects with pending exam prep, including the task', () => {
    const s = with_([prep(TODAY), prep(TODAY, { subject: 'maths' }), prep(TODAY, { status: 'done', subject: 'Art' }), item({ subject: 'History' })])
    expect(buildContext(task, TODAY, s).day.exam_subjects).toBe(2)
    expect(buildContext({ ...task, kind: 'homework' }, TODAY, s).day.exam_subjects).toBe(1)
    expect(validateCondition('day.exam_subjects > 1')).toEqual({ ok: true })
  })
  it('short vocab practice does not make a day mixed', () => {
    const s = with_([item({ scheduledDate: TODAY, kind: 'vocab', subject: 'Maths', topicOrSection: 'Vocab practice', estMinutes: 15 })])
    expect(mixesExamSubjects(task, TODAY, s)).toBe(false)
    expect(mixesExamSubjects(task, TODAY, with_([prep(TODAY)]))).toBe(true)
  })
})

describe('automatic placement', () => {
  it('takes the first day with room where the subject is on its own', () => {
    expect(findFirstFreeDate(input, with_([prep(TODAY), prep('2026-12-15')]))).toBe('2026-12-16')
  })
  it('joins a day that already has the same subject', () => {
    expect(findFirstFreeDate(input, with_([prep(TODAY, frenchPrep)]))).toBe(TODAY)
  })
  it('mixes rather than overloading a day', () => {
    const s = with_([prep(TODAY), prep('2026-12-15', { ...frenchPrep, estMinutes: 140 })], { exams: [maths, { ...french, examDate: '2026-12-16' }] })
    expect(findFirstFreeDate(input, s)).toBe(TODAY)
  })
  it("a student's prefer rule comes first", () => {
    const s = with_([prep(TODAY)], { rules: [{ id: 1, action: 'prefer', condition: 'day.date == "2026-12-14"', remark: '' }] })
    expect(findFirstFreeDate(input, s)).toBe(TODAY)
  })
  it('homework is not affected', () => {
    expect(findFirstFreeDate({ kind: 'homework', examId: null }, with_([prep(TODAY)]))).toBe(TODAY)
  })
})

describe('exam plans', () => {
  const mathsDays = [prep(TODAY), prep('2026-12-15'), prep('2026-12-16')]
  it('with room, a second exam lands on other days than the first, in topic order', () => {
    const plan = distributeTopics(['a', 'b', 'c', 'd'], draft, with_(mathsDays, { exams: [maths] }))
    expect(plan.items.map((i) => i.topicOrSection)).toEqual(['a', 'b', 'c', 'd'])
    for (const i of plan.items) expect(mathsDays.map((m) => m.scheduledDate)).not.toContain(i.scheduledDate)
  })
  it('without room, it mixes rather than overloading or dropping topics', () => {
    const s = with_([prep(TODAY), prep('2026-12-15')], { exams: [maths] })
    const plan = distributeTopics(['a', 'b', 'c', 'd'].map((name) => ({ name, estMinutes: 60 })), { ...draft, examDate: '2026-12-17' }, s)
    expect(plan.items.every((i) => i.scheduledDate && i.scheduledDate < '2026-12-17')).toBe(true)
    for (const load of Object.values(plan.dayLoads ?? {})) expect(load).toBeLessThanOrEqual(120)
    expect(plan.items.some((i) => i.scheduledDate! < '2026-12-16')).toBe(true)
  })
  it('moves an AI date off another subject’s day', () => {
    const ai = { items: [{ index: 0, date: '2026-12-15', estMinutes: 40 }, { index: 1, date: '2026-12-18', estMinutes: 40 }], summary: null }
    const res = validateAiPlan(ai, { ...draft, topics: [{ name: 'a' }, { name: 'b' }] }, with_(mathsDays, { exams: [maths] }))
    expect(res.draft.items.filter((i) => ['a', 'b'].includes(i.topicOrSection)).map((i) => i.scheduledDate)).not.toContain('2026-12-15')
  })
  it('keeps a session the AI put on a good day together', () => {
    const ai = { items: [{ index: 0, date: '2026-12-18', estMinutes: 40 }, { index: 1, date: '2026-12-18', estMinutes: 40 }], summary: null }
    const res = validateAiPlan(ai, { ...draft, topics: [{ name: 'a' }, { name: 'b' }] }, with_(mathsDays, { exams: [maths], overrides: [TODAY].map((date) => ({ date, dayType: 'school' as const, maxSlots: 0 })) }))
    const dates = res.draft.items.filter((i) => ['a', 'b'].includes(i.topicOrSection)).map((i) => i.scheduledDate)
    expect(new Set(dates).size).toBe(1)
  })
})

describe('knock-on moves and replans', () => {
  it('a task pushed off its day goes to a day of its own subject', () => {
    const before = with_([prep(TODAY), prep('2026-12-15'), prep('2026-12-18', frenchPrep)])
    const after = { ...before, overrides: [{ date: '2026-12-18', dayType: 'rest' as const, session: 'normal' as const }] }
    expect(checkAgenda(before, after).repairs).toMatchObject([{ itemId: 3, to: '2026-12-16' }])
  })
  it('tasks that are already mixed stay where they are', () => {
    const s = with_([prep(TODAY), prep(TODAY, frenchPrep)])
    expect(checkAgenda(s, s).repairs).toEqual([])
  })
  it('a replan does not move a topic onto another subject’s day when a free one is as close', () => {
    const s = with_([prep('2026-12-17'), prep('2026-12-18', frenchPrep)])
    for (const o of findOptions(s, [{ dates: ['2026-12-18'] }]).options) {
      expect(o.cascade.find((m) => m.itemId === 2)?.to).not.toBe('2026-12-17')
      expect(o.cascade.some((m) => m.itemId === 1)).toBe(false)
    }
  })
})

describe('groupBySubject', () => {
  it('puts tasks of one subject together, stable within a subject and by first appearance', () => {
    const list = [{ id: 1, subject: 'Maths' }, { id: 2, subject: 'French' }, { id: 3, subject: 'maths' }, { id: 4, subject: 'History' }, { id: 5, subject: 'French' }]
    expect(groupBySubject(list).map((i) => i.id)).toEqual([1, 3, 2, 5, 4])
    expect(groupBySubject([])).toEqual([])
  })
})
