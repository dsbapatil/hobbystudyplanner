import { describe, expect, it } from 'vitest'
import { addRevisionTask, displacedByRevision, planWithRevision, REVISION_TITLES } from '../../shared/utils/exam-plan'
import { validateAiPlan } from '../../shared/utils/exam-plan-ai'
import { exam, item, snap } from './helpers'

// TODAY = Mon 2026-12-14. Exam Fri 2026-12-18 -> revision day Thu 2026-12-17.
const EXAM = { subject: 'Biology', title: 'Test', examDate: '2026-12-18' }
const full = (date: string) => Array.from({ length: 3 }, () => item({ scheduledDate: date, category: 'exam_prep', examId: 99 }))
const revisionOf = (items: Array<{ topicOrSection: string }>) => items.filter((i) => i.topicOrSection === REVISION_TITLES.en)

describe('revision task', () => {
  it('adds a 120 min revision the day before the exam, with no topics that day', () => {
    const d = planWithRevision(['A', 'B', 'C', 'D', 'E'], EXAM, snap(), 'en')
    const rev = revisionOf(d.items)
    expect(rev).toHaveLength(1)
    expect(rev[0]).toMatchObject({ scheduledDate: '2026-12-17', estMinutes: 120 })
    expect(d.items.filter((i) => i.scheduledDate === '2026-12-17')).toHaveLength(1)
    expect(d.items.every((i) => i.scheduledDate)).toBe(true)
  })
  it('uses the Dutch title', () => {
    const d = planWithRevision(['A'], EXAM, snap(), 'nl')
    expect(d.items.some((i) => i.topicOrSection === 'Alles herhalen')).toBe(true)
  })
  it('goes a day earlier when the day before already holds another exam\'s revision', () => {
    const other = item({ scheduledDate: '2026-12-17', category: 'exam_prep', examId: 99, topicOrSection: 'Revise all topics', estMinutes: 120 })
    const d = planWithRevision(['A'], EXAM, snap({ items: [other] }), 'en')
    expect(revisionOf(d.items)[0]!.scheduledDate).toBe('2026-12-16')
    // The same day is only shared when unavoidable (exam tomorrow: only today is allowed).
    const tomorrow = planWithRevision([], { ...EXAM, examDate: '2026-12-15' }, snap({ items: [{ ...other, scheduledDate: '2026-12-14' }] }), 'en')
    expect(revisionOf(tomorrow.items)[0]!.scheduledDate).toBe('2026-12-14')
  })
  it('does not care how many items a day has (no cap)', () => {
    const d = planWithRevision(['A'], EXAM, snap({ items: full('2026-12-17') }), 'en')
    expect(revisionOf(d.items)[0]!.scheduledDate).toBe('2026-12-17')
  })
  it('is skipped when no day is available', () => {
    const items = addRevisionTask([], { ...EXAM, examDate: '2026-12-14' }, snap(), 'en')
    expect(items).toHaveLength(0)
  })
  it('puts no other exam prep on a revision day while alternatives exist', () => {
    const rev = item({ scheduledDate: '2026-12-16', category: 'exam_prep', examId: 1, subject: 'Maths', topicOrSection: 'Revise all topics', estMinutes: 120 })
    const s = snap({ exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-17' })], items: [rev] })
    const d = planWithRevision(['A', 'B', 'C', 'D'], { subject: 'History', title: 'H', examDate: '2026-12-21' }, s, 'en')
    expect(d.items.filter((i) => i.scheduledDate === '2026-12-16').map((i) => i.topicOrSection)).toEqual([])
  })
  it('moves existing exam prep off the new revision day to lighter days before its own exam', () => {
    const prep = item({ scheduledDate: '2026-12-17', category: 'exam_prep', examId: 1, subject: 'Maths', topicOrSection: 'Fractions' })
    const s = snap({ exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-22' })], items: [prep] })
    const d = planWithRevision(['A'], EXAM, s, 'en')
    expect(revisionOf(d.items)[0]!.scheduledDate).toBe('2026-12-17')
    expect(d.displaced).toHaveLength(1)
    expect(d.displaced![0]).toMatchObject({ itemId: prep.id, fromDate: '2026-12-17' })
    expect(d.displaced![0]!.toDate).not.toBe('2026-12-17')
    expect(d.displaced![0]!.toDate < '2026-12-22').toBe(true)
    expect(displacedByRevision('2026-12-17', EXAM, d.items, snap({ items: [] }))).toEqual([])
  })
  it('exam week: tomorrow\'s revision can sit on today\'s exam day, with no prep there', () => {
    const rev = item({ scheduledDate: '2026-12-16', category: 'exam_prep', examId: 1, subject: 'Maths', topicOrSection: 'Revise all topics', estMinutes: 120 })
    const s = snap({ exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-17' })], items: [rev] })
    const d = planWithRevision(['A', 'B'], EXAM, s, 'en')
    // Biology exam is on the 18th: its revision wants the 17th (Maths exam day), which holds no prep.
    expect(revisionOf(d.items)[0]!.scheduledDate).toBe('2026-12-17')
    expect(d.items.filter((i) => i.scheduledDate === '2026-12-16' || i.scheduledDate === '2026-12-17')).toHaveLength(1)
  })
  it('exam tomorrow: only the revision item, today', () => {
    const d = planWithRevision([], { ...EXAM, examDate: '2026-12-15' }, snap(), 'en')
    expect(d.items).toEqual([{ topicOrSection: 'Revise all topics', scheduledDate: '2026-12-14', estMinutes: 120 }])
  })
  it('does not duplicate when a revision-like topic exists', () => {
    const d = planWithRevision(['Chapter 1', 'Herhaling hoofdstuk 2'], EXAM, snap(), 'en')
    expect(d.items).toHaveLength(2)
    const e = planWithRevision(['Review notes'], EXAM, snap(), 'en')
    expect(e.items).toHaveLength(1)
  })
  it('clamps minutes to a smaller day budget (min 60)', () => {
    const s = snap({ overrides: [{ date: '2026-12-17', dayType: 'school', maxSlots: 2 }] })
    expect(planWithRevision(['A'], EXAM, s, 'en').items.find((i) => i.scheduledDate === '2026-12-17')!.estMinutes).toBe(80)
  })
  it('repairs an AI plan that puts a topic on another exam\'s revision day', () => {
    const rev = item({ scheduledDate: '2026-12-15', category: 'exam_prep', examId: 99, topicOrSection: 'Revise all topics', estMinutes: 120 })
    const r0 = validateAiPlan({ items: [{ index: 0, estMinutes: 45, date: '2026-12-15' }], summary: 'x' }, { ...EXAM, topics: [{ name: 'A' }] }, snap({ items: [rev] }), 'en')
    expect(r0.draft.items.find((i) => i.topicOrSection === 'A')!.scheduledDate).not.toBe('2026-12-15')
  })
  it('repairs an AI plan that puts a topic on the revision day', () => {
    const ai = { items: [{ index: 0, estMinutes: 45, date: '2026-12-17' }, { index: 1, estMinutes: 45, date: '2026-12-15' }], summary: 'x' }
    const r = validateAiPlan(ai, { ...EXAM, topics: [{ name: 'A' }, { name: 'B' }] }, snap(), 'en')
    const onDay = r.draft.items.filter((i) => i.scheduledDate === '2026-12-17')
    expect(onDay.map((i) => i.topicOrSection)).toEqual(['Revise all topics'])
    expect(r.draft.items).toHaveLength(3)
    expect(r.source).toBe('mixed')
  })
})
