import { describe, expect, it } from 'vitest'
import { addRevisionTask, planWithRevision, REVISION_TITLES } from '../../shared/utils/exam-plan'
import { validateAiPlan } from '../../shared/utils/exam-plan-ai'
import { item, snap } from './helpers'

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
  it('falls back to an earlier day when the day before is full', () => {
    const d = planWithRevision(['A'], EXAM, snap({ items: full('2026-12-17') }), 'en')
    expect(revisionOf(d.items)[0]!.scheduledDate).toBe('2026-12-16')
  })
  it('is skipped when no day is available', () => {
    const items = addRevisionTask([], EXAM, snap({ items: [...full('2026-12-14'), ...full('2026-12-15'), ...full('2026-12-16'), ...full('2026-12-17')] }), 'en')
    expect(items).toHaveLength(0)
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
  it('repairs an AI plan that puts a topic on the revision day', () => {
    const ai = { items: [{ index: 0, estMinutes: 45, date: '2026-12-17' }, { index: 1, estMinutes: 45, date: '2026-12-15' }], summary: 'x' }
    const r = validateAiPlan(ai, { ...EXAM, topics: [{ name: 'A' }, { name: 'B' }] }, snap(), 'en')
    const onDay = r.draft.items.filter((i) => i.scheduledDate === '2026-12-17')
    expect(onDay.map((i) => i.topicOrSection)).toEqual(['Revise all topics'])
    expect(r.draft.items).toHaveLength(3)
    expect(r.source).toBe('mixed')
  })
})
