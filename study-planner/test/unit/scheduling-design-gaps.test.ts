import { beforeEach, describe, expect, it } from 'vitest'
import type { ProposedChange, ScheduleSnapshot } from '../../shared/types/planner'
import { proposedChangeSchema } from '../../shared/utils/changes-schema'
import { planSchedule, propose, type ProposeResult } from '../../shared/utils/engine'
import { exam, item, resetIds, snap } from './helpers'

// Checks of docs/design/03-scheduling-engine.md against engine behaviour. TODAY = Mon 2026-12-14.
// A test written as it.fails documents a gap that is still open: it passes while the gap exists and goes red once
// the engine is fixed, at which point change it to a plain `it`.

const S = 's'
const run = (changes: ProposedChange[], s: ScheduleSnapshot, params = {}): ProposeResult => propose(changes, s, params, { locale: 'en' })
const rest = (date: string) => ({ date, dayType: 'rest' as const, session: 'normal' as const })
const prepOn = (date: string, p: Parameters<typeof item>[0] = {}) => item({ kind: 'exam_prep', examId: 1, scheduledDate: date, ...p })
const addPrep = (date: string, estMinutes = 40): ProposedChange => ({
  op: 'add_item', summary: S, item: { date, subject: 'Maths', kind: 'exam_prep', topicOrSection: 'New', examId: 1, estMinutes }
})
/** Pending work that fills a day well past even the 240 minute maximum. */
const jam = (date: string) => [1, 2, 3, 4, 5, 6].map(() => item({ scheduledDate: date, kind: 'homework', estMinutes: 60 }))

beforeEach(resetIds)

describe('doc 5.1 step 5: NEEDS_DATES', () => {
  it('a task cannot be proposed without a date: the schema rejects it before the engine runs', () => {
    const noDate = { op: 'add_item', summary: S, item: { subject: 'Maths', kind: 'exam_prep', topicOrSection: 'New', examId: 1 } }
    expect(proposedChangeSchema.safeParse(noDate).success).toBe(false)
  })

  it.fails('GAP 1: propose() returns NEEDS_DATES for a dateless task when there is no room', () => {
    const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']
    const s = snap({ exams: [exam({ examDate: '2026-12-18' })], items: days.flatMap(jam) })
    const dateless = { op: 'add_item', summary: S, item: { date: undefined, subject: 'Maths', kind: 'exam_prep', topicOrSection: 'New', examId: 1 } } as unknown as ProposedChange
    expect(run([dateless], s).status).toBe('NEEDS_DATES')
  })

  it('NEEDS_DATES is never produced by any propose() call today (documented, so a fix is noticed)', () => {
    const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']
    const s = snap({ exams: [exam({ examDate: '2026-12-18' })], items: days.flatMap(jam) })
    const statuses = days.map((d) => run([addPrep(d)], s).status)
    expect(statuses).not.toContain('NEEDS_DATES')
  })
})

describe('doc 5.1 step 5: dates given, no room', () => {
  const full = () => {
    resetIds()
    const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']
    return snap({ exams: [exam({ examDate: '2026-12-18' })], items: days.flatMap(jam) })
  }

  it('the request is still honoured as asked (hard rules hold, nothing is lost)', () => {
    const res = run([addPrep('2026-12-15')], full())
    expect(res.status).not.toBe('BLOCKED')
    expect(res.options.length).toBeGreaterThan(0)
    expect(res.options[0]!.changes[0]).toMatchObject({ op: 'add_item', item: { date: '2026-12-15' } })
    expect(planSchedule(res.options[0]!.changes, full(), {}).ok).toBe(true)
  })

  it.fails('GAP 2: exactly one option, flagged with an over_capacity warning', () => {
    const res = run([addPrep('2026-12-15')], full())
    expect(res.options).toHaveLength(1)
    expect(res.options[0]!.warnings.map((w) => w.code)).toContain('over_capacity')
  })

  it('today the over-full outcome is reported only as day_too_full / doesnt_fit (no over_capacity code anywhere)', () => {
    const res = run([addPrep('2026-12-15')], full())
    const codes = res.options.flatMap((o) => o.warnings.map((w) => w.code))
    expect(codes).not.toContain('over_capacity')
    expect(codes.length).toBeGreaterThan(0)
  })
})

describe('doc 5.1 step 5: vocab/homework with no allowed day', () => {
  // French test on Wed 16th. Vocab may only sit on 14, 15 or 16. All three become rest days.
  const frenchWorld = () => {
    resetIds()
    return snap({
      exams: [exam({ id: 1, subject: 'French', examDate: '2026-12-16' })],
      items: [item({ kind: 'vocab', subject: 'French', language: 'French', topicOrSection: 'Vocab', scheduledDate: '2026-12-15', estMinutes: 15 })]
    })
  }
  const restAll: ProposedChange = { op: 'set_day', summary: S, startDate: '2026-12-14', endDate: '2026-12-16', dayType: 'rest' }

  it.fails('GAP 3: vocab with no allowed day left makes the request BLOCKED with a reason', () => {
    const res = run([restAll], frenchWorld())
    expect(res.status).toBe('BLOCKED')
    expect(res.blocked?.reason).toBeDefined()
  })

  it('today the vocab task is deleted by the option instead (engine.ts moveChanges)', () => {
    const res = run([restAll], frenchWorld())
    expect(res.status).not.toBe('BLOCKED')
    expect(res.options[0]!.changes.some((c) => c.op === 'delete_item' && c.itemId === 1)).toBe(true)
  })

  it('a rest day is refused while there is unfinished homework on it', () => {
    // Mon homework: window is Monday only. Make Monday a rest day.
    const s = snap({ items: [item({ kind: 'homework', scheduledDate: '2026-12-14' })] })
    const res = run([{ op: 'set_day', summary: S, startDate: '2026-12-14', endDate: '2026-12-14', dayType: 'rest' }], s)
    expect(res.status).toBe('BLOCKED')
    expect(res.blocked?.reason).toMatchObject({ key: 'error.rest_day_homework' })
    const restDay: ProposedChange = { op: 'set_day', summary: S, startDate: '2026-12-14', endDate: '2026-12-14', dayType: 'rest' }
    // Done, or removed in the same request: the rest day is fine.
    expect(run([restDay], snap({ items: [item({ kind: 'homework', scheduledDate: '2026-12-14', status: 'done' })] })).status).toBe('CONFIRM')
    expect(run([{ op: 'delete_item', summary: S, itemId: 1 }, restDay], s).status).toBe('CONFIRM')
  })
})

describe('doc 5.2: homework moves inside its window to relieve a full day', () => {
  // Fri 18th: homework 80 min plus a requested 60 min topic = 140 > 130. Sat/Sun are empty and inside the window.
  const friday = () => {
    resetIds()
    return snap({
      exams: [exam({ examDate: '2026-12-23' })],
      items: [item({ kind: 'homework', scheduledDate: '2026-12-18', estMinutes: 80 })]
    })
  }

  it('the option that keeps Friday stretches it to an extended session, with a warning (never silently over budget)', () => {
    const res = run([addPrep('2026-12-18', 60)], friday(), { excludeDates: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'] })
    expect(res.status).not.toBe('BLOCKED')
    const keeps = res.options.filter((o) => o.changes[0]!.op === 'add_item' && (o.changes[0] as { item: { date: string } }).item.date === '2026-12-18')
    expect(keeps.length).toBeGreaterThan(0)
    for (const o of keeps) {
      expect(o.changes.some((c) => c.op === 'set_day' && c.session === 'extended')).toBe(true)
      expect(o.warnings.map((w) => w.code)).toContain('uses_extended')
    }
  })

  it.fails('GAP 4: some option moves the homework to Saturday or Sunday instead of stretching the day', () => {
    const res = run([addPrep('2026-12-18', 60)], friday(), { excludeDates: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'] })
    const movesHomework = res.options.some((o) =>
      o.changes.some((c) => c.op === 'update_item' && c.itemId === 1 && ['2026-12-19', '2026-12-20'].includes(c.patch.scheduledDate ?? '')))
    expect(movesHomework).toBe(true)
  })
})

describe('doc 5.3: the recommended option is the cheapest one that uses no extended/max session', () => {
  const scenarios = (): Array<[string, ScheduleSnapshot, ProposedChange[]]> => {
    resetIds()
    const earlier: ProposedChange = { op: 'update_exam', summary: S, examId: 1, patch: { examDate: '2026-12-18' } }
    const cascade = snap({
      exams: [exam({ examDate: '2026-12-21' })],
      items: [prepOn('2026-12-15'), prepOn('2026-12-18'), prepOn('2026-12-19'), prepOn('2026-12-19'), item({ kind: 'revision', examId: 1, scheduledDate: '2026-12-20', topicOrSection: 'Revision', estMinutes: 80 })]
    })
    resetIds()
    const rule: ProposedChange = { op: 'set_rule', summary: S, action: 'never', condition: 'day.weekday == "fri"', remark: 'No Fridays' }
    const fri = snap({ exams: [exam({ examDate: '2026-12-21' })], items: [prepOn('2026-12-18'), prepOn('2026-12-18'), prepOn('2026-12-15')] })
    return [['exam moves earlier', cascade, [earlier]], ['never-Friday rule', fri, [rule]]]
  }

  it('there is exactly one recommended option and it is listed first', () => {
    for (const [, s, changes] of scenarios()) {
      const res = run(changes, s)
      expect(res.options.filter((o) => o.recommended)).toHaveLength(1)
      expect(res.options[0]!.recommended).toBe(true)
    }
  })

  it('a plain option is recommended over one using extended or max, whenever one exists', () => {
    for (const [name, s, changes] of scenarios()) {
      const res = run(changes, s)
      const plain = res.options.filter((o) => !o.impact.usesExtended && !o.impact.usesMax)
      if (!plain.length) continue
      expect(res.options.find((o) => o.recommended)!.impact.usesExtended, name).toBe(false)
      expect(res.options.find((o) => o.recommended)!.impact.usesMax, name).toBe(false)
    }
  })

  it('among plain options the recommended one has the fewest moves and least extra time (held in these scenarios; engine.ts:352 orders by tier and insertion, so a counter-example may exist)', () => {
    for (const [name, s, changes] of scenarios()) {
      const res = run(changes, s)
      const plain = res.options.filter((o) => !o.impact.usesExtended && !o.impact.usesMax && !o.warnings.some((w) => w.code === 'doesnt_fit'))
      const rec = res.options.find((o) => o.recommended)!
      const cost = (o: typeof rec) => o.impact.moved * 100 + o.impact.additionalMinutes
      for (const o of plain) expect(cost(rec), `${name}: option ${o.id} is cheaper than the recommended ${rec.id}`).toBeLessThanOrEqual(cost(o))
    }
  })
})

describe('rest day on the eve of an exam', () => {
  const eve = () => {
    resetIds()
    return snap({ exams: [exam({ examDate: '2026-12-18' })], items: [item({ kind: 'revision', examId: 1, scheduledDate: '2026-12-17', topicOrSection: 'Revise all topics', estMinutes: 80 })] })
  }
  const restEve: ProposedChange = { op: 'set_day', summary: S, startDate: '2026-12-17', endDate: '2026-12-17', dayType: 'rest' }

  it.fails('GAP 6: making the day before an exam a rest day is refused (propose BLOCKED, planSchedule rejects)', () => {
    expect(run([restEve], eve()).status).toBe('BLOCKED')
    expect(planSchedule([restEve], eve(), {}).ok).toBe(false)
  })
})
