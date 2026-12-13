import { describe, expect, it } from 'vitest'
import { addDays, dateRange, daysBetween, isIsoDate, localIsoDate, weekday } from '../../shared/utils/dates'

describe('dates', () => {
  it('validates ISO dates', () => {
    expect(isIsoDate('2026-12-14')).toBe(true)
    expect(isIsoDate('2026-02-30')).toBe(false)
    expect(isIsoDate('14-12-2026')).toBe(false)
    expect(isIsoDate(20261214)).toBe(false)
  })
  it('adds days across month and year borders', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })
  it('computes weekday and difference', () => {
    expect(weekday('2026-12-14')).toBe(1)
    expect(weekday('2026-12-13')).toBe(0)
    expect(daysBetween('2026-12-14', '2026-12-21')).toBe(7)
    expect(daysBetween('2026-12-21', '2026-12-14')).toBe(-7)
  })
  it('builds inclusive ranges', () => {
    expect(dateRange('2026-12-14', '2026-12-16')).toEqual(['2026-12-14', '2026-12-15', '2026-12-16'])
    expect(dateRange('2026-12-16', '2026-12-14')).toEqual([])
  })
  it('formats local dates', () => {
    expect(localIsoDate(new Date(2026, 0, 5))).toBe('2026-01-05')
  })
})
