import { beforeEach, describe, expect, it } from 'vitest'
import type { IsoDate, StudyItem } from '../../shared/types/planner'
import { checkAgenda } from '../../shared/utils/agenda'
import { buildContext, validateCondition } from '../../shared/utils/agenda-rules'
import { companyFor, occupantsOn } from '../../shared/utils/day-score'
import { distributeTopics, planWithRevision } from '../../shared/utils/exam-plan'
import { validateAiPlan } from '../../shared/utils/exam-plan-ai'
import { findOptions } from '../../shared/utils/replan'
import { buildReshuffleOptions } from '../../shared/utils/reshuffle'
import { findFirstFreeDate } from '../../shared/utils/slots'
import { taskType } from '../../shared/utils/workload'
import { exam, item, resetIds, snap, TODAY } from './helpers'

const french = exam({ id: 2, subject: 'French', examDate: '2026-12-24' }) // 10 days: 14th..23rd
const vocab = (date: IsoDate, p: Partial<StudyItem> = {}) => item({ category: 'exam_prep', examId: 2, subject: 'French', topicOrSection: 'Vocab practice', estMinutes: 15, scheduledDate: date, ...p })
const task = { subject: 'French', topic: 'Vocab unit 3', category: 'exam_prep' as const, minutes: 15, date: TODAY, examId: 2 }
const input = { category: 'exam_prep' as const, examId: 2, topic: 'Vocab unit 3' }
const draft = { subject: 'French', title: 'T', examDate: '2026-12-24' }
const names = (n: number) => Array.from({ length: n }, (_, i) => `Vocab unit ${i + 1}`)
const perDay = (dates: Array<string | null>) => Object.values(dates.reduce<Record<string, number>>((m, d) => ({ ...m, [d!]: (m[d!] ?? 0) + 1 }), {}))
const s = (items: StudyItem[] = []) => snap({ exams: [french], items })

type Task = typeof task
const mixesExamSubjects = (t: Task, date: IsoDate, snapshot: ReturnType<typeof snap>) => companyFor(t, occupantsOn(date, snapshot)).mixed
const vocabClash = (t: Task, date: IsoDate, snapshot: ReturnType<typeof snap>) => companyFor(t, occupantsOn(date, snapshot)).vocabClash

beforeEach(resetIds)

describe('task type and rule variables', () => {
  it('derives the type from the name, in both languages', () => {
    expect(taskType('Woordjes oefenen')).toBe('vocab')
    expect(taskType('Vocab practice')).toBe('vocab')
    expect(taskType('Alles herhalen')).toBe('revision')
    expect(taskType('Passé composé')).toBe('topic')
  })
  it('counts the same subject only', () => {
    const snapshot = s([vocab(TODAY), vocab(TODAY, { subject: 'German' }), vocab(TODAY, { status: 'done' })])
    const ctx = buildContext(task, TODAY, snapshot)
    expect(ctx.task.type).toBe('vocab')
    expect(ctx.day.vocab_same_subject).toBe(2)
    expect(ctx.day.exam_subjects).toBe(0)
    expect(validateCondition('task.type == "vocab" and day.vocab_same_subject > 1')).toEqual({ ok: true })
  })
  it('French + German on one day is fine, Dutch names count', () => {
    expect(vocabClash(task, TODAY, s([vocab(TODAY, { subject: 'German' })]))).toBe(0)
    expect(vocabClash({ ...task, subject: 'Frans', topic: 'Woordjes H3' }, TODAY, s([vocab(TODAY, { subject: 'Frans', topicOrSection: 'Woordjes oefenen' })]))).toBe(1)
  })
  it('is outside subject grouping in both directions', () => {
    const maths = item({ category: 'exam_prep', examId: 1, subject: 'Maths', scheduledDate: TODAY })
    expect(mixesExamSubjects(task, TODAY, s([maths]))).toBe(false)
    expect(mixesExamSubjects({ ...task, topic: 'Verbs' }, TODAY, s([vocab(TODAY, { subject: 'German' })]))).toBe(false)
  })
})

describe('placement', () => {
  it('slot finding skips a day with that language’s vocab, not one with another language’s', () => {
    expect(findFirstFreeDate(input, s([vocab(TODAY)]))).toBe('2026-12-15')
    expect(findFirstFreeDate(input, s([vocab(TODAY, { subject: 'German' })]))).toBe(TODAY)
  })
  it('is not pulled towards its subject’s prep day', () => {
    const maths = exam({ id: 1, subject: 'Maths', examDate: '2026-12-24' })
    const snapshot = snap({ exams: [maths, french], items: [item({ category: 'exam_prep', examId: 1, subject: 'Maths', scheduledDate: TODAY })] })
    expect(findFirstFreeDate(input, snapshot)).toBe(TODAY)
  })
  it('rather joins two other subjects’ prep than double up on its own language', () => {
    const items = [vocab(TODAY), ...['Maths', 'History'].map((subject) => item({ category: 'exam_prep', subject, examId: null, scheduledDate: '2026-12-15', estMinutes: 30 }))]
    expect(mixesExamSubjects(task, '2026-12-15', s(items))).toBe(false)
    expect(findFirstFreeDate(input, snap({ exams: [{ ...french, examDate: '2026-12-16' }], items }))).toBe('2026-12-15')
  })
  it('a plan leaves the light days that already have vocab for the fuller days without', () => {
    const items = [vocab(TODAY), vocab('2026-12-15'), ...['2026-12-16', '2026-12-17'].map((scheduledDate) => item({ scheduledDate, estMinutes: 40 }))]
    const plan = distributeTopics(names(2), { ...draft, examDate: '2026-12-18' }, s(items))
    expect(plan.items.map((i) => i.scheduledDate).sort()).toEqual(['2026-12-16', '2026-12-17'])
  })
  it('5 sessions with 10 days land on 5 different days', () => {
    const plan = distributeTopics(names(5), draft, s())
    expect(new Set(plan.items.map((i) => i.scheduledDate)).size).toBe(5)
  })
  it('more sessions than days: all placed, spread evenly', () => {
    const plan = distributeTopics(names(8), { ...draft, examDate: '2026-12-17' }, snap())
    expect(plan.items.every((i) => i.scheduledDate)).toBe(true)
    expect(perDay(plan.items.map((i) => i.scheduledDate)).sort()).toEqual([2, 3, 3])
  })
  it('a second French test adds no vocab on days that already have French vocab', () => {
    const plan = planWithRevision(['Unit 1'], draft, s([vocab('2026-12-16')]), 'en')
    const dates = plan.items.filter((i) => i.topicOrSection === 'Vocab practice').map((i) => i.scheduledDate)
    expect(dates).toContain('2026-12-15')
    expect(dates).not.toContain('2026-12-16')
  })
  it('repairs AI dates that pile vocab on one day', () => {
    const ai = { items: names(5).map((_, index) => ({ index, date: '2026-12-16', estMinutes: 30 })), summary: null }
    const res = validateAiPlan(ai, { ...draft, topics: names(5).map((name) => ({ name, estMinutes: 30 })) }, s())
    const dates = res.draft.items.filter((i) => /^Vocab unit/.test(i.topicOrSection)).map((i) => i.scheduledDate)
    expect(dates).toHaveLength(5)
    expect(new Set(dates).size).toBe(5)
  })
})

describe('moves', () => {
  it('a knock-on move prefers a day without that language’s vocab', () => {
    const before = s([vocab(TODAY), vocab('2026-12-15'), vocab('2026-12-18')])
    const after = { ...before, overrides: [{ date: '2026-12-18', dayType: 'school' as const, maxSlots: 0 }] }
    expect(checkAgenda(before, after).repairs).toMatchObject([{ itemId: 3, to: '2026-12-16' }])
  })
  it('catch-up options do not put two overdue ones on the same day', () => {
    const fill = buildReshuffleOptions(s([vocab('2026-12-10'), vocab('2026-12-11'), vocab('2026-12-12')]))[0]!
    expect(new Set(fill.moves.map((m) => m.newDate)).size).toBe(3)
  })
  it('a replan puts a blocked one on a day without that language’s vocab', () => {
    const snapshot = s([vocab(TODAY), vocab('2026-12-15'), vocab('2026-12-16')])
    const options = findOptions(snapshot, [{ dates: ['2026-12-15'] }]).options
    expect(options.length).toBeGreaterThan(0)
    for (const o of options) {
      const to = o.cascade.map((m) => m.to)
      expect(o.unplacedItemIds).toEqual([])
      expect(to).not.toContain(TODAY)
      expect(to).not.toContain('2026-12-16')
    }
  })
  it('existing doubled days are left alone', () => {
    const snapshot = s([vocab(TODAY), vocab(TODAY)])
    expect(checkAgenda(snapshot, snapshot).repairs).toEqual([])
    expect(findOptions(snapshot).options).toEqual([])
  })
})

describe('vocab practice without a free day', () => {
  it('is dropped instead of doubled up or parked', () => {
    const french = exam({ id: 1, subject: 'French', examDate: '2026-12-17' })
    const vocab = (date: string) => item({ category: 'exam_prep', subject: 'French', examId: 1, topicOrSection: 'Vocab practice', scheduledDate: date, estMinutes: 15 })
    const items = [vocab('2026-12-14'), vocab('2026-12-15'), vocab('2026-12-16')]
    const before = snap({ exams: [french], items })
    const requested = { ...before, exams: [{ ...french, examDate: '2026-12-16' }] }
    const check = checkAgenda(before, requested)
    expect(check.repairs).toEqual([expect.objectContaining({ itemId: items[2]!.id, to: null })])
  })
})
