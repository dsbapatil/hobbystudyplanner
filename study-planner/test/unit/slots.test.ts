import { beforeEach, describe, expect, it } from 'vitest'
import { findFirstFreeDate, listPlacementDays, reserve } from '../../shared/utils/slots'
import { exam, item, resetIds, snap } from './helpers'

beforeEach(resetIds)
const prep = { kind: 'exam_prep' as const, examId: 1 }
const ex = exam({ examDate: '2026-12-18' })

describe('slots', () => {
  it('finds the first free date from today', () => {
    expect(findFirstFreeDate(prep, snap({ exams: [ex] }))).toBe('2026-12-14')
  })
  it('skips full days', () => {
    const items = [1, 2, 3].map(() => item({ kind: 'exam_prep', examId: 1 }))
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
  it('lists every allowed day with its load in minutes, stopping before the exam', () => {
    const items = [item({ scheduledDate: '2026-12-15', kind: 'exam_prep', examId: 1 })]
    const days = listPlacementDays(prep, snap({ exams: [ex], items }))
    expect(days.map((d) => d.date)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'])
    expect(days.find((d) => d.date === '2026-12-15')).toMatchObject({ loadMinutes: 40, budgetMinutes: 130, rest: false })
    expect(days[0]).toMatchObject({ loadMinutes: 0, budgetMinutes: 130 })
  })
  it('never says no room just because a day has many items: it picks the least overloaded day', () => {
    const heavy = (date: string, n: number) => Array.from({ length: n }, () => item({ scheduledDate: date, kind: 'exam_prep', examId: 1 }))
    const items = [...heavy('2026-12-14', 4), ...heavy('2026-12-15', 3), ...heavy('2026-12-16', 5), ...heavy('2026-12-17', 4)]
    expect(findFirstFreeDate(prep, snap({ exams: [ex], items }))).toBe('2026-12-15')
  })
  it('skips rest days and avoids revision days unless nothing else is allowed', () => {
    const rest = { date: '2026-12-14', dayType: 'rest' as const, session: 'normal' as const }
    expect(findFirstFreeDate(prep, snap({ exams: [ex], overrides: [rest] }))).toBe('2026-12-15')
    expect(findFirstFreeDate(prep, snap({ exams: [ex], overrides: [rest, ...['2026-12-15', '2026-12-16', '2026-12-17'].map((date) => ({ date, dayType: 'rest' as const, session: 'normal' as const }))] }))).toBeNull()
    const other = exam({ id: 2, subject: 'History', examDate: '2026-12-15' })
    const revision = item({ scheduledDate: '2026-12-14', kind: 'revision', examId: 2, subject: 'History', topicOrSection: 'Revise all topics', estMinutes: 80 })
    expect(findFirstFreeDate(prep, snap({ exams: [ex, other], items: [revision] }))).toBe('2026-12-16')
    expect(findFirstFreeDate({ kind: 'exam_prep', examId: 3 }, snap({ exams: [exam({ id: 3, examDate: '2026-12-15' }), other], items: [revision] }))).toBe('2026-12-14')
  })
  it('uses the search horizon for items without a deadline', () => {
    expect(findFirstFreeDate({ kind: 'homework', examId: null }, snap(), { from: '2026-12-19' })).toBe('2026-12-19')
    expect(findFirstFreeDate({ kind: 'vocab', examId: null, language: 'English' }, snap(), { from: '2026-12-19' })).toBe('2026-12-19')
  })
})
