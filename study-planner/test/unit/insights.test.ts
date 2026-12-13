import { describe, expect, it } from 'vitest'
import { examInsights } from '../../shared/utils/insights'
import { exam, item, resetIds, snap, TODAY } from './helpers'

describe('examInsights', () => {
  it('flags exams without a plan and ignores past exams', () => {
    resetIds()
    const r = examInsights(snap({ exams: [exam({ id: 1, examDate: '2026-12-20' }), exam({ id: 2, examDate: '2026-12-01' })] }))
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ id: 1, daysLeft: 6, noPlan: true, prepTotal: 0, risk: 'ok' })
    expect(r[0].freeSlotsBefore).toBe(18)
  })

  it('respects rest days and caps', () => {
    resetIds()
    const s = snap({
      exams: [exam({ id: 1, examDate: '2026-12-16' })],
      overrides: [{ date: '2026-12-15', dayType: 'school', maxSlots: 0 }],
      items: [item({ scheduledDate: TODAY, category: 'homework' })]
    })
    expect(examInsights(s)[0].freeSlotsBefore).toBe(2)
  })

  it('is at_risk when remaining exceeds room', () => {
    resetIds()
    const items = Array.from({ length: 5 }, () => item({ category: 'exam_prep', examId: 1, scheduledDate: TODAY, status: 'spillover' }))
    const s = snap({ exams: [exam({ id: 1, examDate: '2026-12-15' })], items })
    const r = examInsights(s)[0]
    expect(r.prepRemaining).toBe(5)
    expect(r.freeSlotsBefore).toBe(3)
    expect(r.risk).toBe('at_risk')
  })

  it('is tight with overdue prep close to the exam, ok otherwise', () => {
    resetIds()
    const mk = (date: string, status: 'pending' | 'done' = 'pending') => item({ category: 'exam_prep', examId: 1, scheduledDate: date, status })
    const tight = snap({ exams: [exam({ id: 1, examDate: '2026-12-20' })], items: [mk('2026-12-13'), mk('2026-12-17')] })
    expect(examInsights(tight)[0]).toMatchObject({ overdue: 1, risk: 'tight' })
    const ok = snap({ exams: [exam({ id: 1, examDate: '2026-12-20' })], items: [mk('2026-12-15'), mk('2026-12-14', 'done')] })
    expect(examInsights(ok)[0]).toMatchObject({ prepDone: 1, prepRemaining: 1, risk: 'ok' })
  })
})
