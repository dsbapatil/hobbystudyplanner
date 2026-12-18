import { describe, expect, it } from 'vitest'
import { checkAgenda } from '../../shared/utils/agenda'
import { planChanges } from '../../shared/utils/changes'
import type { ProposedChange, ScheduleSnapshot } from '../../shared/types/planner'
import { exam, item, snap } from './helpers'

// TODAY is Monday 2026-12-14. School days hold 3 x 40 = 120 minutes.
const prep = (id: number, scheduledDate: string, topicOrSection = `T${id}`, examId = 2) =>
  item({ id, kind: 'exam_prep', examId, subject: examId === 2 ? 'History' : 'Maths', scheduledDate, topicOrSection, estMinutes: 40 })
const history = exam({ id: 2, subject: 'History', examDate: '2026-12-23' })
const run = (before: ScheduleSnapshot, ...changes: unknown[]) => {
  const r = planChanges(changes as ProposedChange[], before)
  if (!r.ok) throw new Error(r.error)
  return checkAgenda(before, r.snapshot)
}

describe('checkAgenda', () => {
  it('is clean when a change affects nothing else', () => {
    const s = snap({ exams: [history], items: [prep(5, '2026-12-15')] })
    expect(run(s, { op: 'update_item', summary: '', itemId: 5, patch: { scheduledDate: '2026-12-16' } })).toMatchObject({ status: 'clean', repairs: [] })
  })

  it('test moves earlier: prep that would be after it moves before it', () => {
    const s = snap({ exams: [history], items: [prep(5, '2026-12-15'), prep(7, '2026-12-19'), prep(8, '2026-12-21')] })
    const c = run(s, { op: 'update_exam', summary: '', examId: 2, patch: { examDate: '2026-12-18' } })
    expect(c.status).toBe('fixed')
    expect(c.repairs.map((r) => [r.itemId, r.reason])).toEqual([[7, 'after_test'], [8, 'after_test']])
    expect(c.repairs.every((r) => r.to! >= '2026-12-14' && r.to! < '2026-12-18')).toBe(true)
  })

  it('test moves earlier or later: its revision goes to the day before', () => {
    const rev = item({ id: 9, kind: 'revision', examId: 2, subject: 'History', scheduledDate: '2026-12-22', topicOrSection: 'Revise all topics', estMinutes: 80 })
    const s = snap({ exams: [history], items: [prep(5, '2026-12-15'), rev] })
    for (const [to, eve] of [['2026-12-18', '2026-12-17'], ['2026-12-28', '2026-12-27']]) {
      const c = run(s, { op: 'update_exam', summary: '', examId: 2, patch: { examDate: to } })
      expect(c.repairs).toContainEqual(expect.objectContaining({ itemId: 9, to: eve, reason: 'revision_follows_test' }))
    }
  })

  it('test moves to tomorrow with today a rest day: what has no day left is reported', () => {
    const s = snap({ overrides: [{ date: '2026-12-14', dayType: 'rest', session: 'normal' }], exams: [history], items: [prep(7, '2026-12-19')] })
    const c = run(s, { op: 'update_exam', summary: '', examId: 2, patch: { examDate: '2026-12-15' } })
    expect(c.status).toBe('doesnt_fit')
    expect(c.repairs).toEqual([expect.objectContaining({ itemId: 7, to: null })])
    expect(c.after.items.find((i) => i.id === 7)!.status).toBe('spillover')
  })

  it('sick days: prep stranded on them moves off', () => {
    const s = snap({ exams: [history], items: [prep(5, '2026-12-15'), prep(6, '2026-12-17'), prep(7, '2026-12-19')] })
    const c = run(s, { op: 'set_day', summary: '', startDate: '2026-12-14', endDate: '2026-12-17', dayType: 'rest' })
    expect(c.repairs.map((r) => [r.itemId, r.reason])).toEqual([[5, 'no_study_day'], [6, 'no_study_day']])
    expect(c.repairs.every((r) => r.to! > '2026-12-17' && r.to! < '2026-12-23')).toBe(true)
  })

  it('a weekly activity: prep moves off the days that no longer hold it', () => {
    const s = snap({ exams: [history], items: [prep(5, '2026-12-15'), prep(6, '2026-12-15'), prep(7, '2026-12-15')] })
    const c = run(s, { op: 'add_commitment', summary: '', commitment: { name: 'Swim', minutes: 80, weekday: 2, date: null } })
    expect(c.status).toBe('fixed')
    expect(c.repairs.map((r) => [r.itemId, r.reason])).toEqual([[7, 'day_too_full'], [6, 'day_too_full']])
  })

  it('a session added to a full day: something else makes room, the new one stays', () => {
    const s = snap({ exams: [history], items: [prep(5, '2026-12-16'), prep(6, '2026-12-16'), prep(7, '2026-12-16')] })
    const c = run(s, { op: 'add_item', summary: '', item: { date: '2026-12-16', subject: 'History', kind: 'exam_prep', topicOrSection: 'Extra', examId: 2 } })
    expect(c.repairs).toEqual([expect.objectContaining({ itemId: 7, reason: 'day_too_full' })])
  })

  it('a session the student moved somewhere on purpose is never moved back', () => {
    const s = snap({ exams: [history], items: [prep(5, '2026-12-15'), prep(6, '2026-12-16'), prep(7, '2026-12-16'), prep(8, '2026-12-16')] })
    const c = run(s, { op: 'update_item', summary: '', itemId: 5, patch: { scheduledDate: '2026-12-16' } })
    expect(c.repairs.map((r) => r.itemId)).toEqual([8])
  })

  it('is tight when a day gets too full and nothing can make room', () => {
    const hw = (id: number) => item({ id, kind: 'homework', examId: null, scheduledDate: '2026-12-16', estMinutes: 40 })
    const s = snap({ items: [hw(1), hw(2), hw(3)] })
    const c = run(s, { op: 'add_item', summary: '', item: { date: '2026-12-16', subject: 'Maths', kind: 'homework', topicOrSection: 'More', examId: null } })
    expect(c).toMatchObject({ status: 'tight', fullDays: ['2026-12-16'], repairs: [] })
  })

  it('leaves problems that were already there alone', () => {
    const s = snap({ exams: [history], items: [prep(5, '2026-12-24')] })
    expect(run(s, { op: 'add_commitment', summary: '', commitment: { name: 'Swim', minutes: 30, weekday: 5, date: null } }).repairs).toEqual([])
  })

  it('fewer study hours for this kid: the week is rebalanced to fit', () => {
    const s = snap({ exams: [history], items: [prep(5, '2026-12-15'), prep(6, '2026-12-15'), prep(7, '2026-12-15')] })
    const c = run(s, { op: 'set_constraints', summary: '', constraints: { schoolSessionMinutes: 80 } })
    expect(c.repairs).toEqual([expect.objectContaining({ itemId: 7, reason: 'day_too_full' })])
  })

  it('rest day on a school day never moves homework backwards to the previous school day', () => {
    const friHw = item({ id: 20, kind: 'homework', examId: null, scheduledDate: '2026-12-18', topicOrSection: 'Friday HW', estMinutes: 80 })
    const friRes = run(snap({ items: [friHw] }), { op: 'set_day', summary: '', startDate: '2026-12-18', endDate: '2026-12-18', dayType: 'rest' })
    expect(friRes.repairs).toEqual([expect.objectContaining({ itemId: 20, reason: 'no_study_day' })])
    expect(friRes.repairs[0]!.to).toMatch(/^2026-12-(19|20)$/)

    const wedHw = item({ id: 21, kind: 'homework', examId: null, scheduledDate: '2026-12-16', topicOrSection: 'Wed HW', estMinutes: 80 })
    const wedRes = run(snap({ items: [wedHw] }), { op: 'set_day', summary: '', startDate: '2026-12-16', endDate: '2026-12-16', dayType: 'rest' })
    expect(wedRes.repairs).toEqual([expect.objectContaining({ itemId: 21, to: null, reason: 'no_study_day' })])
  })
})
