import { beforeEach, describe, expect, it } from 'vitest'
import type { IsoDate, StudyItem } from '../../shared/types/planner'
import { checkAgenda } from '../../shared/utils/agenda'
import { buildContext, validateCondition } from '../../shared/utils/agenda-rules'
import { companyFor, occupantsOn } from '../../shared/utils/day-score'
import { distributeTopics, planWithRevision } from '../../shared/utils/exam-plan'
import { validateAiPlan } from '../../shared/utils/exam-plan-ai'
import { findOptions } from '../../shared/utils/replan'
import { findFirstFreeDate } from '../../shared/utils/slots'
import { taskType } from '../../shared/utils/workload'
import { exam, item, resetIds, snap, TODAY } from './helpers'

const french = exam({ id: 2, subject: 'French', examDate: '2026-12-24' }) // 10 days: 14th..23rd
const vocab = (date: IsoDate, p: Partial<StudyItem> = {}) => item({ kind: 'vocab', examId: null, subject: 'French', language: 'French', topicOrSection: 'Vocab practice', estMinutes: 15, scheduledDate: date, ...p })
const task = { subject: 'French', topic: 'Vocab unit 3', kind: 'vocab' as const, minutes: 15, date: TODAY, examId: null }
const input = { kind: 'vocab' as const, examId: null, language: 'French', subject: 'French', topic: 'Vocab unit 3' }
const draft = { subject: 'French', title: 'T', examDate: '2026-12-24' }
const names = (n: number) => Array.from({ length: n }, (_, i) => `Vocab unit ${i + 1}`)
const s = (items: StudyItem[] = []) => snap({ exams: [french], items })

type Task = typeof task
const mixesExamSubjects = (t: { subject: string; topic: string; kind: StudyItem['kind'] }, date: IsoDate, snapshot: ReturnType<typeof snap>) => companyFor(t, occupantsOn(date, snapshot)).mixed
const vocabClash = (t: Task, date: IsoDate, snapshot: ReturnType<typeof snap>) => companyFor(t, occupantsOn(date, snapshot)).vocabClash

beforeEach(resetIds)

describe('task kind and rule variables', () => {
  it('derives the type from kind or name', () => {
    expect(taskType('vocab')).toBe('vocab')
    expect(taskType('revision')).toBe('revision')
    expect(taskType('exam_prep')).toBe('topic')
    expect(taskType('Woordjes oefenen')).toBe('vocab')
    expect(taskType('Alles herhalen')).toBe('revision')
  })
  it('exposes task.kind and vocab count in rule context', () => {
    const snapshot = s([vocab(TODAY), vocab(TODAY, { subject: 'German', language: 'German' }), vocab(TODAY, { status: 'done' })])
    const ctx = buildContext(task, TODAY, snapshot)
    expect(ctx.task.kind).toBe('vocab')
    expect(ctx.day.vocab_same_subject).toBe(2)
    expect(ctx.day.exam_subjects).toBe(0)
    expect(validateCondition('task.kind == "vocab" and day.vocab_same_subject > 1')).toEqual({ ok: true })
  })
  it('at most one vocab task per day', () => {
    expect(vocabClash(task, TODAY, s([vocab(TODAY, { subject: 'German', language: 'German' })]))).toBe(1)
    expect(vocabClash({ ...task, subject: 'Frans', topic: 'Woordjes H3' }, TODAY, s([vocab(TODAY, { subject: 'Frans', language: 'Frans', topicOrSection: 'Woordjes oefenen' })]))).toBe(1)
  })
  it('is outside subject grouping in both directions', () => {
    const maths = item({ kind: 'exam_prep', examId: 1, subject: 'Maths', scheduledDate: TODAY })
    expect(mixesExamSubjects(task, TODAY, s([maths]))).toBe(false)
    expect(mixesExamSubjects({ subject: 'French', topic: 'Verbs', kind: 'exam_prep' }, TODAY, s([vocab(TODAY, { subject: 'German', language: 'German' })]))).toBe(false)
  })
})

describe('placement', () => {
  it('slot finding skips a day that already has a vocab task', () => {
    expect(findFirstFreeDate(input, s([vocab(TODAY)]))).toBe('2026-12-15')
    expect(findFirstFreeDate(input, s([vocab(TODAY, { subject: 'German', language: 'German' })]))).toBe('2026-12-15')
  })
  it('is not pulled towards its subject’s prep day', () => {
    const maths = exam({ id: 1, subject: 'Maths', examDate: '2026-12-24' })
    const snapshot = snap({ exams: [maths, french], items: [item({ kind: 'exam_prep', examId: 1, subject: 'Maths', scheduledDate: TODAY })] })
    expect(findFirstFreeDate(input, snapshot)).toBe(TODAY)
  })
  it('rather joins other subjects’ prep than double up on vocab', () => {
    const items = [vocab(TODAY), ...['Maths', 'History'].map((subject) => item({ kind: 'exam_prep', subject, examId: null, scheduledDate: '2026-12-15', estMinutes: 30 }))]
    expect(mixesExamSubjects(task, '2026-12-15', s(items))).toBe(false)
    expect(findFirstFreeDate(input, snap({ exams: [{ ...french, examDate: '2026-12-16' }], items }))).toBe('2026-12-15')
  })
  it('a second French test adds no vocab on days that already have vocab', () => {
    const plan = planWithRevision(['Unit 1'], draft, s([vocab('2026-12-16')]), 'en')
    const dates = plan.items.filter((i) => i.topicOrSection === 'Vocab practice').map((i) => i.scheduledDate)
    expect(dates).toContain('2026-12-15')
    expect(dates).not.toContain('2026-12-16')
  })
})

describe('moves', () => {
  it('a knock-on move off a rest day prefers a day without vocab', () => {
    const before = s([vocab(TODAY), vocab('2026-12-15'), vocab('2026-12-18')])
    const after = { ...before, overrides: [{ date: '2026-12-18', dayType: 'rest' as const, session: 'normal' as const }] }
    expect(checkAgenda(before, after).repairs).toMatchObject([{ itemId: 3, to: '2026-12-16' }])
  })
  it('existing doubled days are left alone', () => {
    const snapshot = s([vocab(TODAY), vocab(TODAY)])
    expect(checkAgenda(snapshot, snapshot).repairs).toEqual([])
    expect(findOptions(snapshot).options).toEqual([])
  })
})

describe('vocab practice without a free day', () => {
  it('is dropped instead of doubled up or parked when exam moves earlier', () => {
    const fr = exam({ id: 1, subject: 'French', examDate: '2026-12-17' })
    const items = [vocab('2026-12-14'), vocab('2026-12-15'), vocab('2026-12-16')]
    const before = snap({ exams: [fr], items })
    const requested = { ...before, exams: [{ ...fr, examDate: '2026-12-15' }] }
    const check = checkAgenda(before, requested)
    expect(check.repairs).toEqual([expect.objectContaining({ itemId: items[2]!.id, to: null })])
  })
})
