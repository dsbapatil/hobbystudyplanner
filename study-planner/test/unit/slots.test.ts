import { beforeEach, describe, expect, it } from 'vitest'
import { findFirstFreeDate, listFreeDays, reserve } from '../../shared/utils/slots'
import { exam, item, resetIds, snap } from './helpers'

beforeEach(resetIds)
const prep = { category: 'exam_prep' as const, examId: 1 }
const ex = exam({ examDate: '2026-12-18' })

describe('slots', () => {
  it('finds the first free date from today', () => {
    expect(findFirstFreeDate(prep, snap({ exams: [ex] }))).toBe('2026-12-14')
  })
  it('skips full days', () => {
    const items = [1, 2, 3].map(() => item({ category: 'exam_prep', examId: 1 }))
    expect(findFirstFreeDate(prep, snap({ exams: [ex], items }))).toBe('2026-12-15')
  })
  it('respects reservations', () => {
    const reserved = new Map<string, number>()
    for (let i = 0; i < 3; i++) reserve(reserved, '2026-12-14')
    expect(findFirstFreeDate(prep, snap({ exams: [ex] }), { reserved })).toBe('2026-12-15')
  })
  it('respects maxPerDay and from', () => {
    const reserved = new Map([['2026-12-14', 1]])
    expect(findFirstFreeDate(prep, snap({ exams: [ex] }), { reserved, maxPerDay: 1 })).toBe('2026-12-15')
    expect(findFirstFreeDate(prep, snap({ exams: [ex] }), { from: '2026-12-16' })).toBe('2026-12-16')
  })
  it('returns null when nothing fits before the deadline', () => {
    expect(findFirstFreeDate(prep, snap({ exams: [ex] }), { from: '2026-12-18' })).toBeNull()
    expect(findFirstFreeDate(prep, snap({ exams: [ex] }), { until: '2026-12-13' })).toBeNull()
  })
  it('lists free days with free counts, stopping before the exam', () => {
    const items = [item({ scheduledDate: '2026-12-15', category: 'exam_prep', examId: 1 })]
    const days = listFreeDays(prep, snap({ exams: [ex], items }))
    expect(days.map((d) => d.date)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'])
    expect(days.find((d) => d.date === '2026-12-15')!.free).toBe(2)
    expect(days[0]!.free).toBe(3)
  })
  it('uses the search horizon for items without a deadline', () => {
    expect(findFirstFreeDate({ category: 'homework', examId: null }, snap(), { from: '2026-12-19' })).toBe('2026-12-19')
    const vac = snap({
      overrides: [
        { date: '2026-12-19', dayType: 'vacation', maxSlots: 3 },
        { date: '2026-12-20', dayType: 'vacation', maxSlots: 3 }
      ]
    })
    expect(findFirstFreeDate({ category: 'homework', examId: null }, vac, { from: '2026-12-19' })).toBe('2026-12-21')
  })
})
