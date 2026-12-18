import { beforeEach, describe, expect, it } from 'vitest'
import { executeTool } from '../../server/agent/tools'
import type { StudentProfile } from '../../shared/types/planner'
import { dayImpact, impactAdvice, lighterDays, touchedDates } from '../../shared/utils/day-impact'
import { exam, item, resetIds, snap, TODAY } from './helpers'

beforeEach(resetIds)

const profile: StudentProfile = { name: 'Sam', schoolYear: '3 havo', locale: 'en', subjects: ['Maths'], vocabLanguages: [], notes: '' }
const run = (name: string, args: unknown, snapshot = snap()) => executeTool(name, args, { snapshot, profile })
const prep = (date: string, p: object = {}) => item({ scheduledDate: date, kind: 'exam_prep', examId: 1, ...p })
const base = (items = [] as ReturnType<typeof item>[]) => snap({ exams: [exam({ id: 1, examDate: '2026-12-21' })], items })

describe('dayImpact statuses', () => {
  const impactOf = (items: ReturnType<typeof item>[], overrides = [] as any[]) => {
    const s = { ...base(items), overrides }
    return dayImpact(['2026-12-15'], base(), s)[0]!
  }
  it('ok, busy (>=85% of the budget), over (>budget) by minutes, not by item count', () => {
    expect(impactOf([prep('2026-12-15')])).toMatchObject({ status: 'ok', minutesAfter: 40, budgetMinutes: 130, itemsAfter: 1, session: 'normal' })
    expect(impactOf([prep('2026-12-15', { estMinutes: 115 })]).status).toBe('busy')
    expect(impactOf([prep('2026-12-15'), prep('2026-12-15'), prep('2026-12-15')]).status).toBe('busy') // 120 >= 110.5
    expect(impactOf([1, 2, 3, 4].map(() => prep('2026-12-15'))).status).toBe('over')
    expect(impactOf([1, 2, 3, 4].map(() => prep('2026-12-15', { estMinutes: 20 }))).status).toBe('ok')
  })
  it('rest day that gets work, and a revision day that holds other exam prep', () => {
    expect(impactOf([prep('2026-12-15')], [{ date: '2026-12-15', dayType: 'rest', session: 'normal' }]).status).toBe('rest')
    const rev = item({ scheduledDate: '2026-12-15', kind: 'revision', examId: 1, topicOrSection: 'Revise all topics', estMinutes: 120 })
    expect(impactOf([rev]).status).toBe('ok') // revision day budget is 170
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
    const after = { ...before, items: [{ ...a, scheduledDate: '2026-12-17' }, item({ id: -1, scheduledDate: '2026-12-18' })], overrides: [{ date: '2026-12-19', dayType: 'weekend' as const, session: 'max' as const }] }
    expect(touchedDates(before, after)).toEqual(['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'])
  })
  it('advice only when a day is over, a rest day or a revision day', () => {
    expect(impactAdvice([impactOf([prep('2026-12-15')])])).toBeNull()
    expect(impactAdvice([impactOf([1, 2, 3, 4].map(() => prep('2026-12-15')))])).toMatch(/update_item/)
    expect(impactAdvice([impactOf([1, 2, 3, 4].map(() => item({ scheduledDate: '2026-12-15' })))])).toMatch(/ask the student/)
  })
  it('lighterDays skips busy, rest and revision days', () => {
    const rev = item({ scheduledDate: '2026-12-15', kind: 'revision', examId: 1, topicOrSection: 'Revise all topics', estMinutes: 80 })
    const s = { ...base([rev, prep('2026-12-16'), prep('2026-12-16'), prep('2026-12-16')]), overrides: [{ date: '2026-12-17', dayType: 'rest' as const, session: 'normal' as const }] }
    expect(lighterDays(s, '2026-12-19')).toEqual([TODAY, '2026-12-18'])
  })
})

describe('agent tools: impact and advice', () => {
  const crowdedDay = () => base([prep('2026-12-15'), prep('2026-12-15'), prep('2026-12-15', { topicOrSection: 'Fractions' })])

  it('propose returns impact for every touched day, no advice when it fits', () => {
    const r = run('propose', { changes: [{ op: 'add_item', date: '2026-12-16', subject: 'Maths', kind: 'exam_prep', topic: 'Decimals' }] }, base())
    const out: any = r.result
    expect(out.impact).toEqual([expect.objectContaining({ date: '2026-12-16', status: 'ok', minutes_after: 40, budget_minutes: 130 })])
    expect(out.advice).toBeUndefined()
  })

  it('adding to a busy day moves other prep on the same card', () => {
    const r = run('propose', { changes: [{ op: 'add_item', date: '2026-12-15', subject: 'Maths', kind: 'exam_prep', topic: 'Extra topic' }] }, crowdedDay())
    const out: any = r.result
    expect(out.agenda_check.status).toBe('fixed')
    expect(out.agenda_check.also_changes.length).toBeGreaterThanOrEqual(1)
  })

  it('moves off a day that receives something new and the card says so in plain words', () => {
    const s = crowdedDay()
    const ids = s.items.map((i) => i.id)
    const r = run('propose', {
      changes: [
        { op: 'add_item', date: '2026-12-15', subject: 'Maths', kind: 'exam_prep', topic: 'Extra topic' },
        ...ids.map((id, k) => ({ op: 'update_item', item_id: id, date: ['2026-12-16', '2026-12-17', '2026-12-18'][k] }))
      ]
    }, s)
    const out: any = r.result
    expect(out.ok).toBe(true)
    expect(out.advice).toBeUndefined()
    expect(out.impact.find((d: any) => d.date === '2026-12-15')).toMatchObject({ minutes_after: 40 })
    const summaries = r.proposal!.proposedChanges!.map((c) => c.summary)
    expect(summaries[1]).toBe('Move "Ex 1" to Wednesday 16 Dec to make room')
    const nl = executeTool('propose', { changes: [
      { op: 'add_item', date: '2026-12-15', subject: 'Maths', kind: 'exam_prep', topic: 'Extra onderwerp' },
      { op: 'update_item', item_id: ids[0], date: '2026-12-16' }
    ] }, { snapshot: s, profile: { ...profile, locale: 'nl' } })
    expect(nl.proposal!.proposedChanges![1]!.summary).toMatch(/^Verplaats "Ex 1" naar woensdag 16 dec.* om ruimte te maken$/)
  })

  it('a day full of homework escalates session when adding exam prep', () => {
    const s = base([item({ scheduledDate: '2026-12-15', estMinutes: 80 }), item({ scheduledDate: '2026-12-15', estMinutes: 60 })])
    const r = run('propose', { changes: [{ op: 'add_item', date: '2026-12-15', subject: 'Maths', kind: 'exam_prep', topic: 'Extra' }] }, s)
    const out: any = r.result
    expect(out.ok).toBe(true)
    expect(out.options.length).toBeGreaterThanOrEqual(1)
  })

  it('propose uses engine default minutes on add_item (no minutes arg)', () => {
    const r = run('propose', { changes: [{ op: 'add_item', date: '2026-12-16', subject: 'Maths', kind: 'exam_prep', topic: 'Decimals' }] }, base())
    expect(r.proposal!.proposedItem).toMatchObject({ estMinutes: 40 })
  })

  it('get_agenda exposes minutes, also for lighter days', () => {
    const s = crowdedDay()
    const sched: any = run('get_agenda', { from: '2026-12-15', to: '2026-12-16' }, s).result
    expect(sched.days[0]).toMatchObject({ load_minutes: 120, capacity_minutes: 130 })
    expect(sched.days[0].tasks.every((i: any) => i.est_minutes === 40)).toBe(true)
    const week: any = run('get_agenda', {}, s).result
    const lighter = week.days.filter((d: any) => d.capacity_minutes > 0 && d.load_minutes < d.capacity_minutes && !d.is_revision_day)
    expect(lighter.slice(0, 3).map((d: any) => d.date)).toEqual([TODAY, '2026-12-15', '2026-12-16'])
    expect(lighter[0]).toMatchObject({ load_minutes: 0, capacity_minutes: 130 })
  })
})
