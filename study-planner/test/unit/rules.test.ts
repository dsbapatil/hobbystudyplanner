import { beforeEach, describe, expect, it } from 'vitest'
import {
  checkPlacement, dayInfo, dayLoad, deadlineFor, defaultDayType, DAILY_SLOT_CAP, effectiveDayType,
  isCategoryAllowed, isDayComplete, isOverdue, maxSlotsFor, nextSchoolDay, overdueItems, visibleItemsOn
} from '../../shared/utils/rules'
import { dayBudgetMinutes } from '../../shared/utils/workload'
import { TODAY, exam, item, resetIds, snap } from './helpers'

beforeEach(resetIds)

describe('day types and caps', () => {
  it('uses weekday defaults', () => {
    expect(defaultDayType('2026-12-14')).toBe('school')
    expect(defaultDayType('2026-12-19')).toBe('weekend')
    expect(defaultDayType('2026-12-20')).toBe('weekend')
    expect(maxSlotsFor(TODAY, [])).toBe(DAILY_SLOT_CAP)
    expect(DAILY_SLOT_CAP).toBe(3)
  })
  it('applies per-day-type defaultSlots while letting per-date overrides win', () => {
    const defaultSlots = { school: 2, weekend: 4 }
    expect(maxSlotsFor('2026-12-14', [], defaultSlots)).toBe(2) // Monday (school)
    expect(maxSlotsFor('2026-12-19', [], defaultSlots)).toBe(4) // Saturday (weekend)
    expect(maxSlotsFor('2026-12-14', [{ date: '2026-12-14', dayType: 'school', maxSlots: 1 }], defaultSlots)).toBe(1)
    const s = snap({
      defaultSlots,
      exams: [exam({ id: 1, examDate: '2026-12-22' })],
      items: [item({ scheduledDate: TODAY, category: 'exam_prep', examId: 1 }), item({ scheduledDate: TODAY, category: 'exam_prep', examId: 1 })]
    })
    expect(dayInfo(TODAY, s)).toMatchObject({ maxSlots: 2, used: 2 })
    expect(dayBudgetMinutes(TODAY, s)).toBe(80)
    // The budget is soft: a third item on a 2-session day is still allowed.
    expect(checkPlacement({ category: 'exam_prep', examId: 1 }, TODAY, s).ok).toBe(true)
    expect(dayInfo('2026-12-19', s)).toMatchObject({ maxSlots: 4, used: 0 })
    expect(dayBudgetMinutes('2026-12-19', s)).toBe(160)
  })
  it('applies overrides', () => {
    const overrides = [{ date: '2026-12-19', dayType: 'school' as const, maxSlots: 1 }, { date: TODAY, dayType: 'vacation' as const, maxSlots: 3 }]
    expect(effectiveDayType('2026-12-19', overrides)).toBe('school')
    expect(maxSlotsFor('2026-12-19', overrides)).toBe(1)
    expect(effectiveDayType(TODAY, overrides)).toBe('vacation')
    expect(nextSchoolDay('2026-12-18', overrides)).toBe('2026-12-19')
  })
  it('masks categories on vacation days only (weekends allow all categories)', () => {
    expect(isCategoryAllowed('homework', 'school')).toBe(true)
    expect(isCategoryAllowed('homework', 'weekend')).toBe(true)
    expect(isCategoryAllowed('next_day_prep', 'weekend')).toBe(true)
    expect(isCategoryAllowed('homework', 'vacation')).toBe(true)
    expect(isCategoryAllowed('next_day_prep', 'vacation')).toBe(false)
    expect(isCategoryAllowed('exam_prep', 'weekend')).toBe(true)
    expect(isCategoryAllowed('exam_prep', 'vacation')).toBe(true)
    const weekendSnap = snap({ items: [item({ scheduledDate: '2026-12-19' }), item({ scheduledDate: '2026-12-19', category: 'exam_prep', examId: 1 })] })
    expect(visibleItemsOn('2026-12-19', weekendSnap)).toHaveLength(2)
    const vacSnap = snap({
      overrides: [{ date: '2026-12-19', dayType: 'vacation', maxSlots: 3 }],
      items: [item({ scheduledDate: '2026-12-19' }), item({ scheduledDate: '2026-12-19', category: 'exam_prep', examId: 1 })]
    })
    expect(visibleItemsOn('2026-12-19', vacSnap)).toHaveLength(2)
    expect(visibleItemsOn('2026-12-19', { ...vacSnap, items: [item({ scheduledDate: '2026-12-19', category: 'next_day_prep' })] })).toHaveLength(0)
  })
  it('does not count spillover toward the day', () => {
    const items = [item(), item({ status: 'spillover' }), item({ status: 'done' })]
    expect(dayLoad(TODAY, items)).toBe(2)
    expect(dayInfo(TODAY, snap({ items }))).toMatchObject({ used: 2, maxSlots: 3, dayType: 'school' })
  })
})

describe('overdue and completion', () => {
  it('only pending past items are overdue', () => {
    const a = item({ scheduledDate: '2026-12-13' })
    const b = item({ scheduledDate: '2026-12-13', status: 'done' })
    const c = item({ scheduledDate: '2026-12-13', status: 'spillover' })
    expect(isOverdue(a, TODAY)).toBe(true)
    expect(overdueItems(snap({ items: [a, b, c] }))).toEqual([a])
  })
  it('day complete ignores optional prep and parked items; empty days are not complete', () => {
    expect(isDayComplete(TODAY, [])).toBe(false)
    const done = item({ status: 'done' })
    expect(isDayComplete(TODAY, [done, item({ category: 'next_day_prep' }), item({ status: 'spillover' })])).toBe(true)
    expect(isDayComplete(TODAY, [done, item()])).toBe(false)
    expect(isDayComplete(TODAY, [item({ category: 'next_day_prep', status: 'done' })])).toBe(false)
  })
})

describe('checkPlacement', () => {
  const ex = exam({ id: 1, examDate: '2026-12-21' })
  const prep = { category: 'exam_prep' as const, examId: 1 }

  it('rejects the past', () => {
    expect(checkPlacement(prep, '2026-12-13', snap({ exams: [ex] }))).toMatchObject({ ok: false, error: 'in_past', message: { key: 'error.in_past' } })
  })
  it('keeps homework on its own day', () => {
    const hw = item({ scheduledDate: TODAY })
    const s = snap({ items: [hw] })
    expect(checkPlacement({ category: 'homework', examId: null, itemId: hw.id }, '2026-12-15', s).error).toBe('homework_fixed')
    expect(checkPlacement({ category: 'homework', examId: null, itemId: hw.id }, TODAY, s).ok).toBe(true)
    // A brand new homework item can be placed on a different school day.
    expect(checkPlacement({ category: 'homework', examId: null }, '2026-12-15', s).ok).toBe(true)
  })
  it('allows homework and prep on weekends, blocks only next-day prep on vacation days, and allows exam prep anywhere', () => {
    const s = snap({ exams: [ex], overrides: [{ date: '2026-12-17', dayType: 'vacation', maxSlots: 3 }] })
    expect(checkPlacement({ category: 'homework', examId: null }, '2026-12-19', s).ok).toBe(true)
    expect(checkPlacement({ category: 'next_day_prep', examId: null }, '2026-12-20', s).ok).toBe(true)
    expect(checkPlacement({ category: 'homework', examId: null }, '2026-12-17', s).ok).toBe(true)
    expect(checkPlacement({ category: 'next_day_prep', examId: null }, '2026-12-17', s).error).toBe('category_not_allowed')
    expect(checkPlacement(prep, '2026-12-17', s).ok).toBe(true)
    expect(checkPlacement(prep, '2026-12-19', s).ok).toBe(true)
  })
  it('requires exam prep to be strictly before the exam', () => {
    const s = snap({ exams: [ex] })
    expect(checkPlacement(prep, '2026-12-20', s).ok).toBe(true)
    expect(checkPlacement(prep, '2026-12-21', s)).toMatchObject({ ok: false, error: 'after_exam_deadline' })
    expect(checkPlacement({ category: 'exam_prep', examId: 99 }, TODAY, s).error).toBe('exam_missing')
    expect(deadlineFor(prep, s)).toBe('2026-12-20')
    expect(deadlineFor({ category: 'homework', examId: null }, s)).toBeNull()
  })
  it('has no per-day item cap: a 4th item on a day is allowed (it is only a heavier day)', () => {
    const items = [item({ scheduledDate: '2026-12-15' }), item({ scheduledDate: '2026-12-15' }), item({ scheduledDate: '2026-12-15', category: 'exam_prep', examId: 1 })]
    const s = snap({ exams: [ex], items })
    expect(checkPlacement(prep, '2026-12-15', s).ok).toBe(true)
    expect(checkPlacement({ ...prep, itemId: items[2]!.id }, '2026-12-15', s).ok).toBe(true)
    const crowded = snap({ exams: [ex], items: [...items, ...items.map((i) => item({ scheduledDate: i.scheduledDate, category: i.category, examId: i.examId }))] })
    expect(checkPlacement(prep, '2026-12-15', crowded).ok).toBe(true)
  })
  it('a no-study day (maxSlots 0) takes no exam prep', () => {
    const s = snap({ exams: [ex], overrides: [{ date: '2026-12-16', dayType: 'school', maxSlots: 0 }] })
    expect(checkPlacement(prep, '2026-12-16', s)).toMatchObject({ ok: false, error: 'no_study_day' })
  })
  it('activities make a day lighter but never off limits', () => {
    const s = snap({ exams: [ex], commitments: [{ id: 1, name: 'Swimming', minutes: 180, weekday: 3, date: null }] })
    expect(dayBudgetMinutes('2026-12-16', s)).toBe(0)
    expect(checkPlacement(prep, '2026-12-16', s).ok).toBe(true)
  })
  it('a weekday limit beats the day-type default', () => {
    const s = snap({ exams: [ex], defaultSlots: { school: 3, fri: 0 } })
    expect(checkPlacement(prep, '2026-12-18', s)).toMatchObject({ error: 'no_study_day' })
    expect(dayBudgetMinutes('2026-12-19', s)).toBe(160)
  })
  it('allows homework, next-day prep and exam prep on a day full of homework', () => {
    const fullDay = [1, 2, 3].map(() => item({ scheduledDate: '2026-12-15', category: 'homework' }))
    const s = snap({ exams: [ex], items: fullDay })
    expect(checkPlacement({ category: 'homework', examId: null }, '2026-12-15', s).ok).toBe(true)
    expect(checkPlacement({ category: 'next_day_prep', examId: null }, '2026-12-15', s).ok).toBe(true)
    expect(checkPlacement(prep, '2026-12-15', s).ok).toBe(true)
  })
})
