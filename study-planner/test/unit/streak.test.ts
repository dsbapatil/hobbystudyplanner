import { beforeEach, describe, expect, it } from 'vitest'
import { computeStreak } from '../../shared/utils/streak'
import { TODAY, item, resetIds } from './helpers'

beforeEach(resetIds)
const done = (date: string, extra = {}) => item({ scheduledDate: date, status: 'done', ...extra })

describe('computeStreak', () => {
  it('is 0 with no items', () => {
    expect(computeStreak([], TODAY)).toBe(0)
  })
  it('counts consecutive complete days including today', () => {
    expect(computeStreak([done(TODAY), done('2026-12-13'), done('2026-12-12')], TODAY)).toBe(3)
  })
  it('skips empty days', () => {
    expect(computeStreak([done(TODAY), done('2026-12-11')], TODAY)).toBe(2)
  })
  it('ignores parked items', () => {
    const items = [done(TODAY), item({ scheduledDate: '2026-12-13', status: 'spillover' }), done('2026-12-12')]
    expect(computeStreak(items, TODAY)).toBe(2)
  })
  it('does not break on an unfinished today', () => {
    expect(computeStreak([item(), done('2026-12-13'), done('2026-12-12')], TODAY)).toBe(2)
  })
  it('breaks on an unfinished past day', () => {
    expect(computeStreak([done(TODAY), item({ scheduledDate: '2026-12-13' }), done('2026-12-12')], TODAY)).toBe(1)
  })
  it('protects the streak on a declared rest day even with unfinished items', () => {
    const overrides = [{ date: '2026-12-13', dayType: 'rest' as const, session: 'normal' as const }]
    expect(computeStreak([done(TODAY), item({ scheduledDate: '2026-12-13' }), done('2026-12-12')], TODAY, overrides)).toBe(2)
  })
  it('does not break or extend the streak when today is a rest day', () => {
    const overrides = [{ date: TODAY, dayType: 'rest' as const, session: 'normal' as const }]
    expect(computeStreak([done(TODAY), done('2026-12-13'), done('2026-12-12')], TODAY, overrides)).toBe(2)
  })
})
