import { describe, expect, it } from 'vitest'
import { distributeTopics } from '../../shared/utils/exam-plan'
import { buildPlanContext, heuristicMinutes, parseAiPlan, planExam, validateAiPlan } from '../../shared/utils/exam-plan-ai'
import { clampItemMinutes, clampTopicMinutes, dayBudgetMinutes, dayLoadMinutes } from '../../shared/utils/workload'
import { item, snap, TODAY } from './helpers'

// TODAY = Mon 2026-12-14. Exam 2026-12-18 (Fri) -> eligible 14,15,16,17.
const EXAM = { subject: 'Biology', title: 'Test', examDate: '2026-12-18' }
const heavy = (date: string, n = 2, est = 60) =>
  Array.from({ length: n }, () => item({ scheduledDate: date, kind: 'exam_prep', examId: 99, estMinutes: est }))

describe('workload helpers', () => {
  it('clamps topic minutes to 30..120 in steps of 5', () => {
    expect(clampTopicMinutes(10)).toBe(30)
    expect(clampTopicMinutes(47)).toBe(45)
    expect(clampTopicMinutes(500)).toBe(120)
    expect(clampTopicMinutes(NaN)).toBe(40)
    expect(clampItemMinutes(5)).toBe(15)
    expect(clampItemMinutes(999)).toBe(240)
    expect(clampItemMinutes(undefined)).toBe(40)
  })
  it('computes load and budget', () => {
    const s = snap({
      items: [item({ scheduledDate: TODAY, estMinutes: 50 }), item({ scheduledDate: TODAY, estMinutes: 30, status: 'spillover' }), item({ scheduledDate: TODAY, estMinutes: 20, status: 'done' })],
      overrides: [{ date: '2026-12-15', dayType: 'rest', session: 'normal' }]
    })
    expect(dayLoadMinutes(TODAY, s)).toBe(50)
    expect(dayBudgetMinutes(TODAY, s)).toBe(130)
    expect(dayBudgetMinutes('2026-12-15', s)).toBe(0)
  })
})

describe('distributeTopics (workload-aware)', () => {
  it('avoids a heavy day when lighter days exist', () => {
    const s = snap({ items: heavy('2026-12-14', 2, 60) })
    const d = distributeTopics([{ name: 'A', estMinutes: 60 }, { name: 'B', estMinutes: 60 }], EXAM, s)
    expect(d.items.map((i) => i.scheduledDate)).not.toContain('2026-12-14')
  })
  it('falls back to the heavy day when nothing else has room', () => {
    const s = snap({
      items: [...heavy('2026-12-14', 1, 40), ...heavy('2026-12-15', 3), ...heavy('2026-12-16', 3), ...heavy('2026-12-17', 3)]
    })
    const d = distributeTopics(['A'], EXAM, s)
    expect(d.items[0]!.scheduledDate).toBe('2026-12-14')
  })
  it('spreads over the period and keeps dates chronological', () => {
    const d = distributeTopics(['A', 'B', 'C', 'D'], EXAM, snap({ settings: { oneSubjectPerDay: false } }))
    expect(d.items.map((i) => i.scheduledDate)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'])
    expect(d.items.map((i) => i.topicOrSection)).toEqual(['A', 'B', 'C', 'D'])
  })
  it('uses the least overloaded day when every day is over budget, and carries estMinutes', () => {
    const s = snap({ items: [...heavy('2026-12-14', 3), ...heavy('2026-12-15', 2), ...heavy('2026-12-16', 3), ...heavy('2026-12-17', 3)] })
    const d = distributeTopics([{ name: 'A', estMinutes: 90 }], EXAM, s)
    expect(d.items[0]).toMatchObject({ scheduledDate: '2026-12-15', estMinutes: 90 })
  })
  it('avoids rest days while another day is allowed', () => {
    const s = snap({ overrides: [{ date: '2026-12-14', dayType: 'rest', session: 'normal' }] })
    const d = distributeTopics(['A', 'B', 'C', 'D'], EXAM, s)
    expect(d.items.every((i) => i.scheduledDate !== '2026-12-14')).toBe(true)
  })
  it('accepts string[] and defaults to 40 minutes', () => {
    const d = distributeTopics(['A'], EXAM, snap())
    expect(d.items[0]!.estMinutes).toBe(40)
  })
})

describe('AI plan', () => {
  const input = { ...EXAM, topics: [{ name: 'Cells' }, { name: 'DNA', estMinutes: 90 }, { name: 'Evolution' }] }

  it('builds context with every day incl. exam day, rest and availability', () => {
    const s = snap({ items: heavy('2026-12-15', 3), exams: [{ id: 5, subject: 'Maths', title: 'M', examDate: '2026-12-19', color: '' }] })
    const ctx = buildPlanContext(input, s)
    expect(ctx.days.map((d) => d.date)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'])
    expect(ctx.days[1]).toMatchObject({ available: true, rest: false, revisionDay: false, loadMinutes: 180, budgetMinutes: 130, weekday: 'Tue' })
    expect(ctx.days[4]!.available).toBe(false)
    expect(ctx.otherExams).toEqual([{ subject: 'Maths', date: '2026-12-19' }])
    expect(ctx.topics[1]).toMatchObject({ studentMinutes: 90 })
  })

  it('parses fenced JSON and rejects junk', () => {
    expect(parseAiPlan('```json\n{"items":[{"index":0,"date":"2026-12-14"}],"summary":" hi "}\n```')).toEqual({
      items: [{ index: 0, date: '2026-12-14' }],
      summary: 'hi'
    })
    expect(parseAiPlan('nope')).toBeNull()
    expect(parseAiPlan('{"items":"x"}')).toBeNull()
  })

  it('accepts a valid AI plan and preserves student minutes', () => {
    const r = validateAiPlan(
      { items: [{ index: 0, estMinutes: 50, date: '2026-12-14' }, { index: 1, estMinutes: 30, date: '2026-12-15' }, { index: 2, estMinutes: 200, date: '2026-12-16' }], summary: 'ok' },
      input,
      snap()
    )
    expect(r.source).toBe('ai')
    expect(r.summary).toBe('ok')
    const by = Object.fromEntries(r.draft.items.map((i) => [i.topicOrSection, i]))
    expect(by.DNA).toMatchObject({ estMinutes: 90, scheduledDate: '2026-12-15' })
    expect(by.Cells!.estMinutes).toBe(50)
    expect(by.Evolution!.estMinutes).toBe(120)
  })

  it('repairs AI dates after the exam or invalid, and replaces a rest day', () => {
    const s = snap({ overrides: [{ date: '2026-12-14', dayType: 'rest', session: 'normal' }] })
    const r = validateAiPlan(
      { items: [{ index: 0, date: '2026-12-14' }, { index: 1, date: '2026-12-19' }, { index: 2, date: 'garbage' }], summary: 'x' },
      input,
      s
    )
    expect(r.source).toBe('fallback')
    for (const i of r.draft.items) {
      expect(i.scheduledDate).not.toBeNull()
      expect(i.scheduledDate! > '2026-12-14' && i.scheduledDate! < '2026-12-18').toBe(true)
    }
    const mixed = validateAiPlan({ items: [{ index: 0, date: '2026-12-16' }, { index: 1, date: '2026-12-19' }], summary: 's' }, input, s)
    expect(mixed.source).toBe('mixed')
    const cells = mixed.draft.items.find((i) => i.topicOrSection === 'Cells')!.scheduledDate!
    expect(cells > '2026-12-14' && cells < '2026-12-18').toBe(true)
    const restDate = validateAiPlan({ items: [{ index: 0, date: '2026-12-14' }], summary: 's' }, input, s)
    expect(restDate.draft.items.find((i) => i.topicOrSection === 'Cells')!.scheduledDate).not.toBe('2026-12-14')
  })

  it('keeps AI dates that have room and moves one off a full day', () => {
    const busy = snap({ items: heavy('2026-12-15', 3) })
    const r = validateAiPlan({ items: [{ index: 0, date: '2026-12-15' }, { index: 1, date: '2026-12-16' }, { index: 2, date: '2026-12-16' }], summary: 's' }, input, busy)
    expect(r.draft.items.find((i) => i.topicOrSection === 'Cells')!.scheduledDate).not.toBe('2026-12-15')
  })

  it('splits topics the AI put on one day into sessions of two', () => {
    const three = { ...EXAM, topics: ['a', 'b', 'c', 'd'].map((name) => ({ name, estMinutes: 30 })) }
    const r = validateAiPlan({ items: three.topics.map((_, index) => ({ index, date: '2026-12-14' })), summary: null }, three, snap())
    const perDay = new Map<string, number>()
    for (const i of r.draft.items.filter((i) => three.topics.some((t) => t.name === i.topicOrSection))) perDay.set(i.scheduledDate!, (perDay.get(i.scheduledDate!) ?? 0) + 1)
    expect([...perDay.values()]).toEqual([2, 2])
  })

  it('falls back completely when the model throws or returns junk', async () => {
    const a = await planExam(input, snap(), async () => {
      throw new Error('timeout')
    })
    expect(a.source).toBe('fallback')
    expect(a.summary).toBeNull()
    expect(a.draft.items.every((i) => i.scheduledDate)).toBe(true)
    expect(a.draft.items.find((i) => i.topicOrSection === 'DNA')!.estMinutes).toBe(90)
    const b = await planExam(input, snap(), async () => 'not json')
    expect(b.source).toBe('fallback')
  })

  it('heuristic minutes', () => {
    expect(heuristicMinutes('Cells')).toBe(45)
    expect(heuristicMinutes('one two three four five six seven eight')).toBe(60)
  })
})
