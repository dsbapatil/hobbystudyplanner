import { beforeEach, describe, expect, it } from 'vitest'
import { executeTool } from '../../server/agent/tools'
import type { StudentProfile } from '../../shared/types/planner'
import { dayImpact, impactAdvice, lighterDays, touchedDates } from '../../shared/utils/day-impact'
import { exam, item, resetIds, snap, TODAY } from './helpers'

beforeEach(resetIds)

const profile: StudentProfile = { name: 'Sam', schoolYear: '3 havo', locale: 'en', subjects: ['Maths'], notes: '' }
const run = (name: string, args: unknown, snapshot = snap()) => executeTool(name, args, { snapshot, profile })
const prep = (date: string, p: object = {}) => item({ scheduledDate: date, category: 'exam_prep', examId: 1, ...p })
const base = (items = [] as ReturnType<typeof item>[]) => snap({ exams: [exam({ id: 1, examDate: '2026-12-21' })], items })

describe('dayImpact statuses', () => {
  const impactOf = (items: ReturnType<typeof item>[], overrides = [] as any[]) => {
    const s = { ...base(items), overrides }
    return dayImpact(['2026-12-15'], base(), s)[0]!
  }
  it('ok, busy (>=85% of the budget), over (>budget) by minutes, not by item count', () => {
    expect(impactOf([prep('2026-12-15')])).toMatchObject({ status: 'ok', minutesAfter: 40, budgetMinutes: 120, itemsAfter: 1, slotsMax: 3 })
    expect(impactOf([prep('2026-12-15', { estMinutes: 105 })]).status).toBe('busy')
    expect(impactOf([prep('2026-12-15'), prep('2026-12-15'), prep('2026-12-15')]).status).toBe('busy') // exactly the budget
    expect(impactOf([1, 2, 3, 4].map(() => prep('2026-12-15'))).status).toBe('over')
    // Four short items fit: there is no item cap.
    expect(impactOf([1, 2, 3, 4].map(() => prep('2026-12-15', { estMinutes: 20 }))).status).toBe('ok')
  })
  it('rest day that gets work, and a revision day that holds other exam prep', () => {
    expect(impactOf([prep('2026-12-15')], [{ date: '2026-12-15', dayType: 'school', maxSlots: 0 }]).status).toBe('rest')
    const rev = prep('2026-12-15', { topicOrSection: 'Revise all topics', estMinutes: 120 })
    expect(impactOf([rev]).status).toBe('busy')
    expect(impactOf([rev, prep('2026-12-15')]).status).toBe('revision_day')
  })
  it('lists movable exam_prep only (never homework, never the revision itself) and parked/done items do not count', () => {
    const hw = item({ scheduledDate: '2026-12-15' })
    const i = impactOf([hw, prep('2026-12-15'), prep('2026-12-15', { status: 'done' }), prep('2026-12-15', { status: 'spillover' })])
    expect(i.movableItems).toHaveLength(1)
    expect(i.movableItems[0]).toMatchObject({ topic: 'Ex 1', estMinutes: 40 })
    expect(i.minutesAfter).toBe(80)
  })
  it('touchedDates finds added, moved and deleted items and changed budgets', () => {
    const a = prep('2026-12-15')
    const b = prep('2026-12-16')
    const before = base([a, b])
    const after = { ...before, items: [{ ...a, scheduledDate: '2026-12-17' }, item({ id: -1, scheduledDate: '2026-12-18' })], overrides: [{ date: '2026-12-19', dayType: 'weekend' as const, maxSlots: 1 }] }
    expect(touchedDates(before, after)).toEqual(['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'])
  })
  it('advice only when a day is over, a rest day or a revision day', () => {
    expect(impactAdvice([impactOf([prep('2026-12-15')])])).toBeNull()
    expect(impactAdvice([impactOf([1, 2, 3, 4].map(() => prep('2026-12-15')))])).toMatch(/update_item/)
    expect(impactAdvice([impactOf([item({ scheduledDate: '2026-12-15' })].concat(Array.from({ length: 3 }, () => item({ scheduledDate: '2026-12-15' }))))])).toMatch(/ask the student/)
  })
  it('lighterDays skips busy, rest and revision days', () => {
    const rev = prep('2026-12-15', { topicOrSection: 'Revise all topics', estMinutes: 120 })
    const s = { ...base([rev, prep('2026-12-16'), prep('2026-12-16'), prep('2026-12-16')]), overrides: [{ date: '2026-12-17', dayType: 'school' as const, maxSlots: 0 }] }
    expect(lighterDays(s, '2026-12-19')).toEqual([TODAY, '2026-12-18'])
  })
})

describe('agent tools: impact and advice', () => {
  const crowdedDay = () => base([prep('2026-12-15'), prep('2026-12-15'), prep('2026-12-15', { topicOrSection: 'Fractions' })])

  it('propose_changes returns impact for every touched day, no advice when it fits', () => {
    const r = run('propose_changes', { changes: [{ op: 'add_item', date: '2026-12-16', subject: 'Maths', category: 'exam_prep', topic: 'Decimals' }] }, base())
    const out: any = r.result
    expect(out.impact).toEqual([expect.objectContaining({ date: '2026-12-16', status: 'ok', minutes_after: 40, budget_minutes: 120 })])
    expect(out.advice).toBeUndefined()
  })

  it('a revision add defaults to 90 minutes and, on a busy day, the engine moves the other prep on the same card', () => {
    const r = run('propose_changes', { changes: [{ op: 'add_item', date: '2026-12-15', subject: 'Maths', category: 'exam_prep', topic: 'Revise everything' }] }, crowdedDay())
    // Only the request is proposed; /api/agenda/propose adds the knock-on moves to the card again.
    expect(r.proposal!.proposedChanges).toEqual([expect.objectContaining({ op: 'add_item', item: expect.objectContaining({ estMinutes: 90 }) })])
    const out: any = r.result
    expect(out.agenda_check.status).toBe('fixed')
    expect(out.agenda_check.also_changes).toHaveLength(3)
    expect(out.impact.find((d: any) => d.date === '2026-12-15')).toMatchObject({ minutes_after: 90 })
  })

  it('moves off a day that receives something new and the card says so in plain words', () => {
    const s = crowdedDay()
    const ids = s.items.map((i) => i.id)
    const r = run('propose_changes', {
      changes: [
        { op: 'add_item', date: '2026-12-15', subject: 'Maths', category: 'exam_prep', topic: 'Revise everything' },
        ...ids.map((id, k) => ({ op: 'update_item', item_id: id, date: ['2026-12-16', '2026-12-17', '2026-12-18'][k] }))
      ]
    }, s)
    const out: any = r.result
    expect(out.ok).toBe(true)
    expect(out.advice).toBeUndefined()
    expect(out.impact.find((d: any) => d.date === '2026-12-15')).toMatchObject({ minutes_after: 90 })
    const summaries = r.proposal!.proposedChanges!.map((c) => c.summary)
    expect(summaries[1]).toBe('Move "Ex 1" to Wednesday 16 Dec to make room')
    const nl = executeTool('propose_changes', { changes: [
      { op: 'add_item', date: '2026-12-15', subject: 'Maths', category: 'exam_prep', topic: 'Herhaal alles' },
      { op: 'update_item', item_id: ids[0], date: '2026-12-16' }
    ] }, { snapshot: s, profile: { ...profile, locale: 'nl' } })
    expect(nl.proposal!.proposedChanges![1]!.summary).toMatch(/^Verplaats "Ex 1" naar woensdag 16 dec.* om ruimte te maken$/)
  })

  it('a day that only holds homework is reported as tight', () => {
    const s = base([item({ scheduledDate: '2026-12-15' }), item({ scheduledDate: '2026-12-15' }), item({ scheduledDate: '2026-12-15' })])
    const r = run('propose_changes', { changes: [{ op: 'add_item', date: '2026-12-15', subject: 'Maths', category: 'exam_prep', topic: 'Revise everything' }] }, s)
    const out: any = r.result
    expect(out.impact[0]).toMatchObject({ status: 'over' })
    expect(out.impact[0].movable_items).toEqual([])
    expect(out.agenda_check).toMatchObject({ status: 'tight', days_that_get_too_full: ['2026-12-15'] })
  })

  it('est_minutes can be set explicitly on add_item', () => {
    const r = run('propose_changes', { changes: [{ op: 'add_item', date: '2026-12-16', subject: 'Maths', category: 'exam_prep', topic: 'Decimals', est_minutes: 60 }] }, base())
    expect(r.proposal!.proposedItem).toMatchObject({ estMinutes: 60 })
  })

  it('get_schedule exposes minutes, also for lighter days', () => {
    const s = crowdedDay()
    const sched: any = run('get_schedule', { from: '2026-12-15', to: '2026-12-16' }, s).result
    expect(sched.days[0]).toMatchObject({ loadMinutes: 120, budgetMinutes: 120 })
    expect(sched.days[0].items.every((i: any) => i.est_minutes === 40)).toBe(true)
    const week: any = run('get_schedule', {}, s).result
    const lighter = week.days.filter((d: any) => d.budgetMinutes > 0 && d.loadMinutes < d.budgetMinutes && !d.revision_day)
    expect(lighter.slice(0, 3).map((d: any) => d.date)).toEqual([TODAY, '2026-12-16', '2026-12-17'])
    expect(lighter[0]).toMatchObject({ loadMinutes: 0, budgetMinutes: 120 })
  })
})
