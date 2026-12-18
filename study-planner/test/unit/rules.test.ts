import { beforeEach, describe, expect, it } from 'vitest'
import {
  checkPlacement, dayInfo, deadlineFor, defaultDayType, effectiveDayType,
  homeworkWindow, isDayComplete, isOverdue, isRestDay, nextSchoolDay, overdueItems, visibleItemsOn
} from '../../shared/utils/rules'
import { dayBudgetMinutes } from '../../shared/utils/workload'
import { TODAY, exam, item, resetIds, snap } from './helpers'

beforeEach(resetIds)

describe('day types and sessions', () => {
  it('uses weekday defaults and public holidays as rest days', () => {
    expect(defaultDayType('2026-12-14')).toBe('school')
    expect(defaultDayType('2026-12-19')).toBe('weekend')
    expect(defaultDayType('2026-12-20')).toBe('weekend')
    expect(defaultDayType('2026-12-25')).toBe('rest')
    expect(defaultDayType('2026-12-26')).toBe('rest')
    expect(defaultDayType('2027-01-01')).toBe('rest')
  })
  it('computes day capacity from session minutes (130 school, 170 weekend/extended, 240 max, 0 rest)', () => {
    const s = snap({
      overrides: [
        { date: '2026-12-15', dayType: 'school', session: 'extended' },
        { date: '2026-12-16', dayType: 'school', session: 'max' },
        { date: '2026-12-17', dayType: 'rest', session: 'normal' }
      ],
      items: [item({ scheduledDate: TODAY, kind: 'homework', estMinutes: 80 })]
    })
    expect(dayBudgetMinutes('2026-12-14', s)).toBe(130)
    expect(dayBudgetMinutes('2026-12-15', s)).toBe(170)
    expect(dayBudgetMinutes('2026-12-16', s)).toBe(240)
    expect(dayBudgetMinutes('2026-12-17', s)).toBe(0)
    expect(dayBudgetMinutes('2026-12-19', s)).toBe(170)
    expect(dayInfo(TODAY, s)).toMatchObject({ dayType: 'school', session: 'normal', capacityMinutes: 130, loadMinutes: 80, freeMinutes: 50 })
  })
  it('applies student settings overrides', () => {
    const s = snap({ settings: { schoolSessionMinutes: 100, weekendSessionMinutes: 150 } })
    expect(dayBudgetMinutes('2026-12-14', s)).toBe(100)
    expect(dayBudgetMinutes('2026-12-19', s)).toBe(150)
  })
  it('applies day type overrides and finds next school day', () => {
    const overrides = [
      { date: '2026-12-19', dayType: 'school' as const, session: 'normal' as const },
      { date: TODAY, dayType: 'vacation' as const, session: 'normal' as const }
    ]
    expect(effectiveDayType('2026-12-19', overrides)).toBe('school')
    expect(effectiveDayType(TODAY, overrides)).toBe('vacation')
    expect(nextSchoolDay('2026-12-18', overrides)).toBe('2026-12-19')
  })
  it('does not count spillover toward day load', () => {
    const items = [item({ estMinutes: 40 }), item({ status: 'spillover', estMinutes: 40 }), item({ status: 'done', estMinutes: 40 })]
    expect(dayInfo(TODAY, snap({ items }))).toMatchObject({ loadMinutes: 40, capacityMinutes: 130, dayType: 'school' })
    expect(visibleItemsOn(TODAY, snap({ items }))).toHaveLength(3)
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
  it('day complete ignores parked items; empty days are not complete', () => {
    expect(isDayComplete(TODAY, [])).toBe(false)
    const done = item({ status: 'done' })
    expect(isDayComplete(TODAY, [done, item({ status: 'spillover' })])).toBe(true)
    expect(isDayComplete(TODAY, [done, item()])).toBe(false)
  })
})

describe('checkPlacement (hard rules)', () => {
  const ex = exam({ id: 1, examDate: '2026-12-21' })
  const prep = { kind: 'exam_prep' as const, examId: 1 }

  it('rejects the past', () => {
    expect(checkPlacement(prep, '2026-12-13', snap({ exams: [ex] }))).toMatchObject({ ok: false, error: 'in_past', message: { key: 'error.in_past' } })
  })
  it('rejects single tasks over 240 minutes', () => {
    expect(checkPlacement({ ...prep, minutes: 241 }, TODAY, snap({ exams: [ex] }))).toMatchObject({ ok: false, error: 'task_too_long' })
    expect(checkPlacement({ ...prep, minutes: 240 }, TODAY, snap({ exams: [ex] })).ok).toBe(true)
  })
  it('moves homework only inside its school-day window (e.g. Friday -> Fri..Sun, not Monday)', () => {
    // 2026-12-18 is Friday, 2026-12-21 is Monday
    expect(homeworkWindow('2026-12-18', [])).toEqual({ from: '2026-12-18', until: '2026-12-20' })
    expect(homeworkWindow('2026-12-14', [])).toEqual({ from: '2026-12-14', until: '2026-12-14' })
    const friHw = item({ scheduledDate: '2026-12-18', kind: 'homework' })
    const s = snap({ items: [friHw] })
    expect(checkPlacement({ kind: 'homework', examId: null, itemId: friHw.id }, '2026-12-19', s).ok).toBe(true)
    expect(checkPlacement({ kind: 'homework', examId: null, itemId: friHw.id }, '2026-12-20', s).ok).toBe(true)
    expect(checkPlacement({ kind: 'homework', examId: null, itemId: friHw.id }, '2026-12-21', s).error).toBe('homework_window')
  })
  it('allows vocab up to and including its language exam date', () => {
    const enExam = exam({ id: 2, subject: 'English', examDate: '2026-12-18' })
    const s = snap({ exams: [enExam] })
    expect(checkPlacement({ kind: 'vocab', examId: null, language: 'English' }, '2026-12-18', s).ok).toBe(true)
    expect(checkPlacement({ kind: 'vocab', examId: null, language: 'English' }, '2026-12-19', s).error).toBe('after_exam_deadline')
    expect(checkPlacement({ kind: 'vocab', examId: null, language: 'French' }, '2026-12-28', s).ok).toBe(true)
  })
  it('requires exam_prep strictly before the exam and revision exactly on the day before', () => {
    const s = snap({ exams: [ex] })
    expect(checkPlacement(prep, '2026-12-20', s).ok).toBe(true)
    expect(checkPlacement(prep, '2026-12-21', s)).toMatchObject({ ok: false, error: 'after_exam_deadline' })
    expect(checkPlacement({ kind: 'exam_prep', examId: 99 }, TODAY, s).error).toBe('exam_missing')
    expect(checkPlacement({ kind: 'revision', examId: 1 }, '2026-12-20', s).ok).toBe(true)
    expect(checkPlacement({ kind: 'revision', examId: 1 }, '2026-12-19', s).error).toBe('revision_day_only')
    expect(deadlineFor(prep, s)).toBe('2026-12-20')
  })
  it('treats rest days as soft (granular checkPlacement allows them, isRestDay identifies them)', () => {
    const s = snap({ exams: [ex], overrides: [{ date: '2026-12-16', dayType: 'rest', session: 'normal' }] })
    expect(isRestDay('2026-12-16', s.overrides)).toBe(true)
    expect(dayBudgetMinutes('2026-12-16', s)).toBe(0)
    expect(checkPlacement(prep, '2026-12-16', s).ok).toBe(true)
  })
  it('activities subtract from day capacity without blocking hard placement', () => {
    const s = snap({ exams: [ex], commitments: [{ id: 1, name: 'Swimming', minutes: 180, weekday: 3, date: null }] })
    expect(dayBudgetMinutes('2026-12-16', s)).toBe(0)
    expect(checkPlacement(prep, '2026-12-16', s).ok).toBe(true)
  })
})
