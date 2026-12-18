import { beforeEach, describe, expect, it } from 'vitest'
import type { ProposedChange, ScheduleSnapshot } from '../../shared/types/planner'
import { planSchedule, propose } from '../../shared/utils/engine'
import { distributeTopics, planWithRevision } from '../../shared/utils/exam-plan'
import {
  checkPlacement, effectiveDayType, homeworkWindow, isPublicHoliday, isReservedForOtherExam, vocabDeadline
} from '../../shared/utils/rules'
import { findFirstFreeDate, listPlacementDays } from '../../shared/utils/slots'
import { dayBudgetMinutes, dayFreeMinutes, dayLoadMinutes, daySessionMinutes } from '../../shared/utils/workload'
import { exam, item, resetIds, snap, TODAY } from './helpers'

// TODAY = Mon 2026-12-14. Scheduler edge cases: determinism, deadlines, capacity, rest days, overlapping exams,
// past dates, empty input.

const S = 's'
const day = (date: string, dayType: 'school' | 'weekend' | 'rest' | 'vacation', session: 'normal' | 'extended' | 'max' = 'normal') => ({ date, dayType, session })
const mk = (examDate: string, subject = 'Biology') => ({ subject, title: 'Test', examDate })
const run = (changes: ProposedChange[], s: ScheduleSnapshot, params = {}) => propose(changes, s, params, { locale: 'en' })
const prepOn = (date: string, p: Parameters<typeof item>[0] = {}) => item({ kind: 'exam_prep', examId: 1, scheduledDate: date, ...p })

beforeEach(resetIds)

describe('determinism', () => {
  const topics = ['Cells', 'DNA', 'Evolution', 'Ecology', 'Organs']
  const world = () => {
    resetIds()
    return snap({
      exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-18' }), exam({ id: 2, subject: 'French', examDate: '2026-12-22' })],
      items: [prepOn('2026-12-15'), prepOn('2026-12-16', { estMinutes: 60 }), item({ scheduledDate: '2026-12-17' })]
    })
  }

  it('planWithRevision gives the identical plan on every call', () => {
    const a = planWithRevision(topics, mk('2026-12-23'), world(), 'en')
    for (let n = 0; n < 5; n++) expect(planWithRevision(topics, mk('2026-12-23'), world(), 'en')).toEqual(a)
  })

  it('does not depend on the order of the snapshot rows', () => {
    const a = planWithRevision(topics, mk('2026-12-23'), world(), 'en')
    const shuffled = world()
    shuffled.items.reverse()
    shuffled.exams.reverse()
    expect(planWithRevision(topics, mk('2026-12-23'), shuffled, 'en')).toEqual(a)
  })

  it('does not mutate the snapshot', () => {
    const s = world()
    const copy = structuredClone(s)
    planWithRevision(topics, mk('2026-12-23'), s, 'nl')
    distributeTopics(topics, mk('2026-12-23'), s)
    expect(s).toEqual(copy)
  })

  it('propose returns the same options on every call', () => {
    const changes: ProposedChange[] = [{ op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-16' } }]
    const s = () => {
      resetIds()
      return snap({ exams: [exam()], items: [prepOn('2026-12-15'), prepOn('2026-12-18'), prepOn('2026-12-19')] })
    }
    const a = run(changes, s())
    expect(run(changes, s())).toEqual(a)
    expect(run(changes, s())).toEqual(a)
  })

  it('same plan in English and Dutch (only the wording differs)', () => {
    const en = planWithRevision(topics, mk('2026-12-23'), world(), 'en')
    const nl = planWithRevision(topics, mk('2026-12-23'), world(), 'nl')
    expect(nl.items.map((i) => i.scheduledDate)).toEqual(en.items.map((i) => i.scheduledDate))
  })
})

describe('exam deadlines', () => {
  it('prep is strictly before the exam; revision is exactly on the eve', () => {
    const d = planWithRevision(['A', 'B', 'C', 'D'], mk('2026-12-21'), snap(), 'en')
    const revision = d.items.filter((i) => i.topicOrSection === 'Revise all topics')
    expect(revision).toHaveLength(1)
    expect(revision[0]!.scheduledDate).toBe('2026-12-20')
    for (const i of d.items) expect(i.scheduledDate! < '2026-12-21').toBe(true)
  })

  it('exam tomorrow: everything lands today, nothing on exam day', () => {
    const d = distributeTopics(['A', 'B'], mk('2026-12-15'), snap())
    expect(d.items.map((i) => i.scheduledDate)).toEqual([TODAY, TODAY])
  })

  it('exam today or in the past: no date at all, never a date in the past', () => {
    for (const examDate of [TODAY, '2026-12-10']) {
      const d = distributeTopics(['A', 'B'], mk(examDate), snap())
      expect(d.items.every((i) => i.scheduledDate === null)).toBe(true)
    }
  })

  it('exam today: no revision task is invented', () => {
    const d = planWithRevision(['A'], mk(TODAY), snap(), 'en')
    expect(d.items.some((i) => i.topicOrSection === 'Revise all topics')).toBe(false)
  })

  it('exam tomorrow: the eve is today, so the revision lands today', () => {
    const d = planWithRevision(['A'], mk('2026-12-15'), snap(), 'en')
    expect(d.items.find((i) => i.topicOrSection === 'Revise all topics')?.scheduledDate).toBe(TODAY)
  })

  it('no revision when the eve is a rest day', () => {
    const s = snap({ overrides: [day('2026-12-20', 'rest')] })
    const d = planWithRevision(['A', 'B'], mk('2026-12-21'), s, 'en')
    expect(d.items.some((i) => i.topicOrSection === 'Revise all topics')).toBe(false)
  })

  it('hard rule: prep cannot be placed on or after the exam, nor in the past', () => {
    const s = snap({ exams: [exam()] })
    const input = { kind: 'exam_prep' as const, examId: 1 }
    expect(checkPlacement(input, '2026-12-21', s)).toMatchObject({ ok: false, error: 'after_exam_deadline' })
    expect(checkPlacement(input, '2026-12-22', s)).toMatchObject({ ok: false, error: 'after_exam_deadline' })
    expect(checkPlacement(input, '2026-12-20', s).ok).toBe(true)
    expect(checkPlacement(input, '2026-12-13', s)).toMatchObject({ ok: false, error: 'in_past' })
    expect(checkPlacement(input, TODAY, s).ok).toBe(true)
  })

  it('hard rule: revision only on the eve; unknown exam is rejected', () => {
    const s = snap({ exams: [exam()] })
    expect(checkPlacement({ kind: 'revision', examId: 1 }, '2026-12-19', s)).toMatchObject({ ok: false, error: 'revision_day_only' })
    expect(checkPlacement({ kind: 'revision', examId: 1 }, '2026-12-20', s).ok).toBe(true)
    expect(checkPlacement({ kind: 'exam_prep', examId: 42 }, '2026-12-16', s)).toMatchObject({ ok: false, error: 'exam_missing' })
  })

  it('hard rule: a task longer than 240 minutes is rejected', () => {
    expect(checkPlacement({ kind: 'homework', examId: null, minutes: 241 }, TODAY, snap())).toMatchObject({ ok: false, error: 'task_too_long' })
    expect(checkPlacement({ kind: 'homework', examId: null, minutes: 240 }, TODAY, snap()).ok).toBe(true)
  })

  it('the search never goes past the deadline', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-17' })] })
    const dates = listPlacementDays({ kind: 'exam_prep', examId: 1 }, s).map((d) => d.date)
    expect(dates).toEqual(['2026-12-14', '2026-12-15', '2026-12-16'])
  })

  it('vocab deadline follows the language exam, with English or Dutch names, and takes the latest', () => {
    const exams = [exam({ id: 1, subject: 'Frans', examDate: '2026-12-18' }), exam({ id: 2, subject: 'French', examDate: '2026-12-22' })]
    expect(vocabDeadline('French', exams)).toBe('2026-12-22')
    expect(vocabDeadline('frans', exams)).toBe('2026-12-22')
    expect(vocabDeadline('German', exams)).toBeNull()
    expect(vocabDeadline('', exams)).toBeNull()
    expect(vocabDeadline(null, exams)).toBeNull()
  })
})

describe('capacity', () => {
  it('session minutes by day type and session', () => {
    const s = snap({ overrides: [day('2026-12-15', 'school', 'extended'), day('2026-12-16', 'school', 'max'), day('2026-12-17', 'rest')] })
    expect(daySessionMinutes(TODAY, s)).toBe(130) // school
    expect(daySessionMinutes('2026-12-19', s)).toBe(170) // weekend
    expect(daySessionMinutes('2026-12-15', s)).toBe(170) // extended
    expect(daySessionMinutes('2026-12-16', s)).toBe(240) // max
    expect(daySessionMinutes('2026-12-17', s)).toBe(0) // rest
  })

  it('a rest day has no capacity even with an extended/max session on it', () => {
    const s = snap({ overrides: [day('2026-12-15', 'rest', 'max')] })
    expect(dayBudgetMinutes('2026-12-15', s)).toBe(0)
  })

  it('commitments (weekly and one-off) reduce the budget, never below zero', () => {
    const s = snap({
      commitments: [
        { id: 1, name: 'Swim', minutes: 60, weekday: 1, date: null },
        { id: 2, name: 'Dentist', minutes: 30, weekday: null, date: TODAY }
      ]
    })
    expect(dayBudgetMinutes(TODAY, s)).toBe(40)
    const huge = snap({ commitments: [{ id: 1, name: 'Camp', minutes: 500, weekday: null, date: TODAY }] })
    expect(dayBudgetMinutes(TODAY, huge)).toBe(0)
    expect(dayFreeMinutes(TODAY, huge)).toBe(0)
  })

  it('the day before an exam gets the larger revision-day budget', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-16' })] })
    expect(daySessionMinutes('2026-12-15', s)).toBe(170)
    expect(daySessionMinutes('2026-12-14', s)).toBe(130)
  })

  it('a past exam does not make its eve a revision day', () => {
    const s = snap({ today: '2026-12-20', exams: [exam({ examDate: '2026-12-16' })] })
    expect(daySessionMinutes('2026-12-15', s)).toBe(130)
  })

  it('custom settings change the budget', () => {
    expect(dayBudgetMinutes(TODAY, snap({ settings: { schoolSessionMinutes: 100 } }))).toBe(100)
  })

  it('only pending items count towards load', () => {
    const s = snap({ items: [item({ estMinutes: 50 }), item({ estMinutes: 30, status: 'done' }), item({ estMinutes: 20, status: 'spillover' })] })
    expect(dayLoadMinutes(TODAY, s)).toBe(50)
    expect(dayFreeMinutes(TODAY, s)).toBe(80)
  })

  it('placement prefers a day with room over a full day', () => {
    const full = [1, 2, 3].map(() => item({ scheduledDate: TODAY, kind: 'homework', estMinutes: 60 }))
    const s = snap({ exams: [exam()], items: full })
    expect(findFirstFreeDate({ kind: 'exam_prep', examId: 1 }, s)).not.toBe(TODAY)
  })

  it('every topic gets a date even when all days are over budget (nothing is dropped)', () => {
    const items = ['2026-12-14', '2026-12-15', '2026-12-16'].flatMap((d) => [1, 2, 3].map(() => item({ scheduledDate: d, estMinutes: 60 })))
    const d = distributeTopics(['A', 'B', 'C'], mk('2026-12-17'), snap({ items }))
    expect(d.items.every((i) => i.scheduledDate !== null)).toBe(true)
  })
})

describe('rest days and holidays', () => {
  it('25/26 December and 1 January are rest days by default; an override wins', () => {
    expect(isPublicHoliday('2026-12-25')).toBe(true)
    expect(isPublicHoliday('2027-01-01')).toBe(true)
    expect(isPublicHoliday('2026-12-24')).toBe(false)
    expect(effectiveDayType('2026-12-25', [])).toBe('rest')
    expect(effectiveDayType('2026-12-25', [day('2026-12-25', 'weekend')])).toBe('weekend')
  })

  it('topics skip a holiday rest day while other days exist', () => {
    const d = distributeTopics(['A', 'B', 'C', 'D'], { subject: 'Biology', title: 'T', examDate: '2026-12-28' }, snap({ today: '2026-12-23' }))
    expect(d.items.every((i) => i.scheduledDate !== '2026-12-25' && i.scheduledDate !== '2026-12-26')).toBe(true)
  })

  it('findFirstFreeDate gives null when every day in the window is a rest day', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-17' })], overrides: ['2026-12-14', '2026-12-15', '2026-12-16'].map((d) => day(d, 'rest')) })
    expect(findFirstFreeDate({ kind: 'exam_prep', examId: 1 }, s)).toBeNull()
  })

  it('only rest days left before the test: topics are not dropped and stay inside the window (rest is a last resort)', () => {
    const s = snap({ overrides: ['2026-12-14', '2026-12-15', '2026-12-16'].map((d) => day(d, 'rest')) })
    const d = distributeTopics(['A', 'B'], mk('2026-12-17'), s)
    expect(d.items).toHaveLength(2)
    for (const i of d.items) expect(i.scheduledDate === null || (i.scheduledDate >= TODAY && i.scheduledDate < '2026-12-17')).toBe(true)
  })

  it('a task is never silently put on a rest day by propose (soft rule enforced)', () => {
    const s = snap({ exams: [exam()], overrides: [day('2026-12-17', 'rest')] })
    const add: ProposedChange = { op: 'add_item', summary: S, item: { date: '2026-12-17', subject: 'Maths', kind: 'exam_prep', topicOrSection: 'New', examId: 1 } }
    const res = run([add], s)
    for (const o of res.options) {
      const placed = o.changes[0]
      expect(placed?.op === 'add_item' && placed.item.date).not.toBe('2026-12-17')
    }
  })

  it('vacation days accept study (they are not rest days)', () => {
    const s = snap({ exams: [exam()], overrides: [day('2026-12-16', 'vacation')] })
    expect(listPlacementDays({ kind: 'exam_prep', examId: 1 }, s).some((d) => d.date === '2026-12-16' && !d.rest)).toBe(true)
  })
})

describe('overlapping exams', () => {
  const two = (a: string, b: string) => snap({ exams: [exam({ id: 1, subject: 'Maths', examDate: a }), exam({ id: 2, subject: 'French', examDate: b })] })

  it('two exams on the same day: prep for both stays before that day', () => {
    const s = two('2026-12-18', '2026-12-18')
    for (const examId of [1, 2]) {
      const dates = listPlacementDays({ kind: 'exam_prep', examId }, s).map((d) => d.date)
      expect(dates.every((d) => d < '2026-12-18')).toBe(true)
      expect(dates).toHaveLength(4)
    }
  })

  it('the exam day and the eve of another subject are reserved; own eve and same-subject exams are not', () => {
    const s = two('2026-12-18', '2026-12-21')
    expect(isReservedForOtherExam('2026-12-20', 1, s)).toBe(true) // French eve, Maths prep
    expect(isReservedForOtherExam('2026-12-21', 1, s)).toBe(true)
    expect(isReservedForOtherExam('2026-12-17', 1, s)).toBe(false) // own eve
    expect(isReservedForOtherExam('2026-12-17', 2, s)).toBe(true) // Maths eve, French prep
    const same = snap({ exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-18' }), exam({ id: 2, subject: 'maths', examDate: '2026-12-21' })] })
    expect(isReservedForOtherExam('2026-12-20', 1, same)).toBe(false)
  })

  it('a finished exam reserves nothing', () => {
    const s = snap({ today: '2026-12-19', exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-18' }), exam({ id: 2, subject: 'French', examDate: '2026-12-22' })] })
    expect(isReservedForOtherExam('2026-12-18', 2, s)).toBe(false)
  })

  it('prep for the later exam avoids the earlier exam day and its eve when other days exist', () => {
    const s = two('2026-12-17', '2026-12-22')
    const d = distributeTopics(['A', 'B', 'C'], { subject: 'French', title: 'T', examDate: '2026-12-22' }, snap({ exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-17' })] }))
    expect(d.items.every((i) => i.scheduledDate !== '2026-12-16' && i.scheduledDate !== '2026-12-17')).toBe(true)
    expect(s.exams).toHaveLength(2)
  })

  it('two revision sessions the same day for different exams are both valid per hard rules', () => {
    const s = two('2026-12-18', '2026-12-18')
    expect(checkPlacement({ kind: 'revision', examId: 1 }, '2026-12-17', s).ok).toBe(true)
    expect(checkPlacement({ kind: 'revision', examId: 2 }, '2026-12-17', s).ok).toBe(true)
  })
})

describe('past dates and empty input', () => {
  it('propose BLOCKS adding or moving a task into the past, even with direct', () => {
    const add: ProposedChange = { op: 'add_item', summary: S, item: { date: '2026-12-13', subject: 'Maths', kind: 'homework', topicOrSection: 'x', examId: null } }
    expect(run([add], snap()).status).toBe('BLOCKED')
    expect(run([add], snap(), { direct: true }).status).toBe('BLOCKED')
    expect(run([add], snap()).assessment.error).toBe('in_past')
  })

  it('moving a task onto today is fine; past tasks are left alone by a request that does not touch them', () => {
    const s = snap({ exams: [exam()], items: [prepOn('2026-12-10'), prepOn('2026-12-16')] })
    const res = run([{ op: 'update_item', summary: S, itemId: 2, patch: { scheduledDate: TODAY } }], s)
    expect(res.status).not.toBe('BLOCKED')
    for (const o of res.options) expect(o.changes.some((c) => c.op === 'update_item' && c.itemId === 1)).toBe(false)
  })

  it('no subjects/topics: an empty draft, no crash', () => {
    const d = distributeTopics([], mk('2026-12-21'), snap())
    expect(d.items).toEqual([])
    expect(d.dayLoads).toEqual({})
    expect(() => planWithRevision([], mk('2026-12-21'), snap(), 'en')).not.toThrow()
  })

  it('an empty snapshot is fine', () => {
    expect(findFirstFreeDate({ kind: 'homework', examId: null }, snap())).toBe(TODAY)
    expect(listPlacementDays({ kind: 'homework', examId: null }, snap()).length).toBeGreaterThan(0)
  })

  it('propose with no changes does not throw', () => {
    expect(() => run([], snap())).not.toThrow()
  })

  it('planSchedule on a missing item reports not_found with its index', () => {
    const bad: ProposedChange = { op: 'delete_item', summary: S, itemId: 99 }
    expect(planSchedule([bad], snap(), {})).toEqual({ ok: false, index: 0, error: 'not_found' })
  })

  it('a year-old exam list does not break placement', () => {
    const s = snap({ exams: [exam({ id: 1, examDate: '2025-01-10' })], items: [] })
    expect(findFirstFreeDate({ kind: 'homework', examId: null }, s)).toBe(TODAY)
  })
})

describe('homework window', () => {
  it('Friday homework may move Fri..Sun; Monday homework stays on Monday', () => {
    expect(homeworkWindow('2026-12-18', [])).toEqual({ from: '2026-12-18', until: '2026-12-20' })
    expect(homeworkWindow('2026-12-14', [])).toEqual({ from: '2026-12-14', until: '2026-12-14' })
  })

  it('weekend homework belongs to the last school day before it', () => {
    expect(homeworkWindow('2026-12-19', [])).toEqual({ from: '2026-12-18', until: '2026-12-20' })
  })

  it('a vacation Monday stretches the window', () => {
    expect(homeworkWindow('2026-12-18', [day('2026-12-21', 'vacation')])).toEqual({ from: '2026-12-18', until: '2026-12-21' })
  })
})

describe('escalation ladder', () => {
  it('an over-full day with nowhere else to go is stretched to an extended session, with a warning', () => {
    const exams = [exam({ id: 1, subject: 'Maths', examDate: '2026-12-18' })]
    const s = snap({ exams, items: [prepOn('2026-12-15'), prepOn('2026-12-15'), prepOn('2026-12-15')] })
    const add: ProposedChange = { op: 'add_item', summary: S, item: { date: '2026-12-15', subject: 'Maths', kind: 'exam_prep', topicOrSection: 'Extra', examId: 1 } }
    const res = run([add], s, { excludeDates: [TODAY, '2026-12-16', '2026-12-17'] })
    expect(res.status).not.toBe('BLOCKED')
    const best = res.options[0]!
    const stretched = best.changes.find((c) => c.op === 'set_day')
    expect(stretched).toMatchObject({ session: 'extended', startDate: '2026-12-15' })
    expect(best.warnings.map((w) => w.code)).toContain('uses_extended')
    expect(planSchedule(best.changes, s, {}).ok).toBe(true)
  })

  it('every option returned by propose is accepted by planSchedule and respects the exam deadline', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-18' })], items: [prepOn('2026-12-15'), prepOn('2026-12-16'), prepOn('2026-12-17')] })
    const res = run([{ op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-16' } }], s)
    expect(res.status).not.toBe('BLOCKED')
    for (const o of res.options) {
      const r = planSchedule(o.changes, s, {})
      expect(r.ok).toBe(true)
      if (r.ok) expect(r.plan.snapshot.items.every((i) => i.status !== 'pending' || i.examId !== 1 || i.scheduledDate < '2026-12-16')).toBe(true)
    }
  })
})

describe('two exams on the same day are allowed', () => {
  const world = () => {
    resetIds()
    return snap({
      exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-18' }), exam({ id: 2, subject: 'French', examDate: '2026-12-21' })],
      items: [prepOn('2026-12-15'), prepOn('2026-12-16', { examId: 2, subject: 'French' })]
    })
  }

  it('moving one exam onto the other exam date is accepted and moves nothing that already fits', () => {
    const res = run([{ op: 'update_exam', summary: S, examId: 2, patch: { examDate: '2026-12-18' } }], world())
    expect(res.status).not.toBe('BLOCKED')
    expect(res.options[0]!.changes.filter((c) => c.op === 'update_item')).toEqual([])
    expect(planSchedule(res.options[0]!.changes, world(), {}).ok).toBe(true)
  })

  it('adding prep for either exam when both share a date is accepted', () => {
    const shared = world()
    shared.exams[1] = { ...shared.exams[1]!, examDate: '2026-12-18' }
    for (const examId of [1, 2]) {
      const add: ProposedChange = { op: 'add_item', summary: S, item: { date: '2026-12-16', subject: 'X', kind: 'exam_prep', topicOrSection: 'New', examId } }
      expect(run([add], shared).status).not.toBe('BLOCKED')
    }
  })
})
