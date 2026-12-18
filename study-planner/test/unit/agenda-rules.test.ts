import { beforeEach, describe, expect, it } from 'vitest'
import {
  BUILTIN_RULES,
  DEFAULT_RULES,
  buildContext,
  evaluateCondition,
  evaluateRules,
  validateCondition
} from '../../shared/utils/agenda-rules'
import type { AgendaRule, RuleContext, RuleTask } from '../../shared/utils/agenda-rules'
import { TODAY, exam, item, resetIds, snap } from './helpers'

beforeEach(resetIds)

const task = (p: Partial<RuleTask> = {}): RuleTask => ({
  subject: 'Maths',
  topic: 'Fractions',
  category: 'exam_prep',
  minutes: 40,
  date: TODAY,
  examId: 1,
  ...p
})
const s = snap({ exams: [exam()] }) // exam on 2026-12-21
const ctx = (p: Partial<RuleTask> = {}, date = TODAY, snapshot = s): RuleContext => buildContext(task(p), date, snapshot)
const keys = (p: Partial<RuleTask>, date: string, snapshot = s) => {
  const r = evaluateRules(task(p), date, snapshot, [...BUILTIN_RULES, ...DEFAULT_RULES])
  return { never: r.never.map((x) => x.key), avoid: r.avoid.map((x) => x.key), prefer: r.prefer.map((x) => x.key) }
}

describe('validateCondition', () => {
  it.each([...BUILTIN_RULES, ...DEFAULT_RULES].map((r) => r.condition))('accepts %s', (src) => {
    expect(validateCondition(src)).toEqual({ ok: true })
  })

  it.each([
    "task.subject == 'maths'",
    'day.days_from_today >= -1',
    'not (day.weekday == "sat" or day.weekday == "sun")',
    '"FRI" == day.weekday',
    'task.minutes <= 37.5',
    'day.date != task.date'
  ])('accepts %s', (src) => {
    expect(validateCondition(src)).toEqual({ ok: true })
  })

  it.each([
    ['', /empty/],
    ['day.minutes == "x"', /type mismatch/],
    ['task.subject > 3', /only works between numbers/],
    ['day.date < task.date', /only works between numbers/],
    ['day.minutes', /must be true\/false/],
    ['"x"', /must be true\/false/],
    ['not day.minutes', /must be true\/false/],
    ['day.minutes and day.subjects > 1', /must be true\/false/],
    ['day.weekday == "friday"', /unknown day.weekday value "friday".*fri/],
    ['"holiday" != day.type', /unknown day.type value/],
    ['task.category == "exam"', /unknown task.category value/],
    ['task.color == "red"', /unknown variable "task.color"/],
    ['task.subject == Maths', /unknown variable "Maths"/],
    ['day.minutes = 3', /use ==/],
    ['day.minutes === 3', /use == or !=/],
    ['day.minutes <> 3', /use !=/],
    ['day.minutes > 3 && day.subjects > 1', /use and, or, not/],
    ['day.minutes > 3 || day.subjects > 1', /use and, or, not/],
    ['!(day.minutes > 3)', /use and, or, not/],
    ['day.minutes + 10 > 3', /arithmetic/],
    ['day.minutes > 3 AND day.subjects > 1', /lowercase "and"/],
    ['NOT (day.minutes > 3)', /lowercase "not"/],
    ['1 < day.minutes < 5', /chained/],
    ['(day.minutes > 3) == (day.subjects > 1)', /not conditions/],
    ['(day.minutes > 3', /missing closing/],
    ['day.minutes > 3)', /after the condition/],
    ['day.minutes >', /ends too early/],
    ['task.subject == "Maths', /unclosed string/],
    ['day.minutes > 3and', /invalid number/]
  ])('rejects %s', (src, message) => {
    const r = validateCondition(src)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(message)
  })

  it('bounds length and nesting', () => {
    expect(validateCondition(`task.topic == "${'a'.repeat(500)}"`)).toMatchObject({ ok: false, error: expect.stringMatching(/too long/) })
    expect(validateCondition(`${'('.repeat(30)}day.minutes > 1${')'.repeat(30)}`)).toMatchObject({ ok: false, error: expect.stringMatching(/too deeply/) })
    expect(validateCondition(`${'not '.repeat(30)}day.minutes > 1`)).toMatchObject({ ok: false, error: expect.stringMatching(/too deeply/) })
  })
})

describe('injection-ish input', () => {
  it.each([
    'constructor',
    'constructor == "x"',
    '__proto__ == "x"',
    'task.__proto__ == "x"',
    'task.constructor == "x"',
    'day.toString == "x"',
    'task.constructor.constructor("return process")() == 1',
    'day.minutes > 1; process.exit()',
    'day.minutes > 1;',
    '`${process}` == "x"',
    'globalThis == 1',
    'day["minutes"] > 1'
  ])('rejects %s', (src) => {
    expect(validateCondition(src).ok).toBe(false)
    expect(() => evaluateCondition(src, ctx())).toThrow()
  })

  it('treats code inside a string literal as text', () => {
    expect(evaluateCondition('task.topic == "process.exit(); __proto__"', ctx())).toBe(false)
    expect(evaluateCondition('task.topic == "__proto__"', ctx({ topic: '__proto__' }))).toBe(true)
  })
})

describe('evaluateCondition', () => {
  const c = ctx()

  it('compares strings case-insensitively', () => {
    expect(evaluateCondition('task.subject == "mAtHs"', c)).toBe(true)
    expect(evaluateCondition('task.subject != "MATHS"', c)).toBe(false)
    expect(evaluateCondition('day.weekday == "MON"', c)).toBe(true)
  })

  it.each([
    ['<', 40, false], ['<=', 40, true], ['>', 40, false], ['>=', 40, true], ['==', 40, true], ['!=', 40, false]
  ])('task.minutes %s %i -> %s', (op, n, expected) => {
    expect(evaluateCondition(`task.minutes ${op} ${n}`, c)).toBe(expected)
  })

  it('binds and tighter than or', () => {
    const t = 'task.minutes == 40'
    const f = 'task.minutes == 0'
    expect(evaluateCondition(`${t} or ${f} and ${f}`, c)).toBe(true)
    expect(evaluateCondition(`(${t} or ${f}) and ${f}`, c)).toBe(false)
    expect(evaluateCondition(`${f} and ${f} or ${t}`, c)).toBe(true)
  })

  it('binds not tighter than and / or', () => {
    const t = 'task.minutes == 40'
    const f = 'task.minutes == 0'
    expect(evaluateCondition(`not ${f} and ${f}`, c)).toBe(false)
    expect(evaluateCondition(`not (${f} and ${f})`, c)).toBe(true)
    expect(evaluateCondition(`not ${t} or ${t}`, c)).toBe(true)
    expect(evaluateCondition(`not not ${t}`, c)).toBe(true)
  })

  it('makes every comparison with a null days_to_exam false; not is plain negation', () => {
    const none = ctx({ examId: null })
    expect(none.day.days_to_exam).toBeNull()
    for (const op of ['==', '!=', '<', '<=', '>', '>=']) {
      expect(evaluateCondition(`day.days_to_exam ${op} 1`, none)).toBe(false)
      expect(evaluateCondition(`1 ${op} day.days_to_exam`, none)).toBe(false)
    }
    expect(evaluateCondition('day.days_to_exam == day.days_to_exam', none)).toBe(false)
    expect(evaluateCondition('not (day.days_to_exam == 1)', none)).toBe(true)
  })
})

describe('buildContext', () => {
  it('computes dates relative to today and to the exam', () => {
    expect(ctx({}, '2026-12-20').day.days_to_exam).toBe(1)
    expect(ctx({}, '2026-12-22').day.days_to_exam).toBe(-1)
    expect(ctx({}, '2026-12-13').day.days_from_today).toBe(-1)
    expect(ctx({}, '2026-12-16').day).toMatchObject({ date: '2026-12-16', weekday: 'wed', type: 'school', days_from_today: 2 })
    expect(ctx({}, '2026-12-20').day).toMatchObject({ weekday: 'sun', type: 'weekend' })
  })

  it('has no days_to_exam for an unknown exam', () => {
    expect(ctx({ examId: 99 }).day.days_to_exam).toBeNull()
  })

  it('totals pending items on the date, including the task', () => {
    const withItems = snap({
      items: [
        item({ estMinutes: 30, subject: 'Physics' }),
        item({ estMinutes: 20, subject: 'maths' }),
        item({ estMinutes: 100, subject: 'History', status: 'done' }),
        item({ estMinutes: 100, subject: 'Art', status: 'spillover' }),
        item({ estMinutes: 100, subject: 'Music', scheduledDate: '2026-12-15' })
      ]
    })
    expect(ctx({}, TODAY, withItems).day).toMatchObject({ minutes: 90, subjects: 2 })
  })

  it('does not count the stored copy of the task twice', () => {
    const own = item({ estMinutes: 40 })
    const withItems = snap({ items: [own, item({ estMinutes: 30 })] })
    expect(ctx({ id: own.id, minutes: 60 }, TODAY, withItems).day.minutes).toBe(90)
  })

  it('reports rest days as rest, whatever the stored day type', () => {
    const rest = snap({ overrides: [{ date: TODAY, dayType: 'vacation', maxSlots: 0 }] })
    expect(ctx({}, TODAY, rest).day.type).toBe('rest')
    expect(ctx({}, TODAY, snap({ defaultSlots: { mon: 0 } })).day.type).toBe('rest')
    expect(ctx({}, TODAY, snap({ overrides: [{ date: TODAY, dayType: 'vacation', maxSlots: 2 }] })).day.type).toBe('vacation')
  })

  it('exposes revision topics as "Revision" in en and nl', () => {
    expect(ctx({ topic: 'Herhaling alles' }).task.topic).toBe('Revision')
    expect(ctx({ topic: 'Full revision' }).task.topic).toBe('Revision')
    expect(ctx().task.topic).toBe('Fractions')
  })
})

describe('evaluateRules', () => {
  it('built-in: past dates', () => {
    expect(keys({}, '2026-12-13').never).toContain('no_past')
    expect(keys({}, TODAY).never).not.toContain('no_past')
  })

  it('built-in: exam prep strictly before the exam', () => {
    expect(keys({}, '2026-12-21').never).toContain('prep_before_exam')
    expect(keys({}, '2026-12-22').never).toContain('prep_before_exam')
    expect(keys({}, '2026-12-20').never).not.toContain('prep_before_exam')
    expect(keys({ examId: null }, '2026-12-22').never).not.toContain('prep_before_exam')
  })

  it('built-in: homework stays on its date', () => {
    expect(keys({ category: 'homework', examId: null }, '2026-12-15').never).toContain('homework_fixed')
    expect(keys({ category: 'homework', examId: null }, TODAY).never).toEqual([])
  })

  it('built-in: rest days block everything but homework', () => {
    const rest = snap({ exams: [exam()], overrides: [{ date: TODAY, dayType: 'school', maxSlots: 0 }] })
    expect(keys({}, TODAY, rest).never).toContain('rest_day')
    expect(keys({ category: 'next_day_prep', examId: null }, TODAY, rest).never).toContain('rest_day')
    expect(keys({ category: 'homework', examId: null }, TODAY, rest).never).not.toContain('rest_day')
  })

  it('default: 120 minutes on a school day, including the task', () => {
    const busy = snap({ exams: [exam()], items: [item({ estMinutes: 90 })] })
    expect(keys({ minutes: 30 }, TODAY, busy).never).toEqual([])
    expect(keys({ minutes: 35 }, TODAY, busy).never).toEqual(['max_minutes_school'])
  })

  it('default: 160 minutes on other days', () => {
    const sat = '2026-12-19'
    const busy = snap({ exams: [exam()], items: [item({ estMinutes: 130, scheduledDate: sat })] })
    expect(keys({ minutes: 30 }, sat, busy).never).toEqual([])
    expect(keys({ minutes: 35 }, sat, busy).never).toEqual(['max_minutes_free'])
  })

  it("default: avoid exam prep next to another subject's exam prep", () => {
    const physics = (category: 'exam_prep' | 'homework') => snap({ exams: [exam()], items: [item({ subject: 'Physics', category, estMinutes: 15 })] })
    expect(keys({}, TODAY, physics('exam_prep')).avoid).toEqual(['same_subject_prep'])
    expect(keys({}, TODAY, physics('homework')).avoid).toEqual([])
    expect(keys({ category: 'homework', examId: null }, TODAY, physics('exam_prep')).avoid).toEqual([])
  })

  it('default: prefer revision the day before the exam', () => {
    expect(keys({ topic: 'Herhalen' }, '2026-12-20').prefer).toEqual(['revision_day_before'])
    expect(keys({ topic: 'Revision' }, '2026-12-19').prefer).toEqual([])
    expect(keys({}, '2026-12-20').prefer).toEqual([])
  })

  it('spec examples of student rules', () => {
    const rules: AgendaRule[] = [
      { id: 1, action: 'never', condition: 'task.subject == "Maths" and day.weekday == "fri"', remark: 'no Maths on Fridays' },
      { id: 2, action: 'never', condition: 'day.weekday == "wed" and day.minutes > 30', remark: 'max 30 min on Wednesdays' },
      { id: 3, action: 'prefer', condition: 'task.subject == "Physics" and day.type == "weekend"', remark: 'Physics at the weekend' }
    ]
    const ids = (p: Partial<RuleTask>, date: string) => {
      const r = evaluateRules(task(p), date, s, rules)
      return { never: r.never.map((x) => x.id), prefer: r.prefer.map((x) => x.id) }
    }
    expect(ids({}, '2026-12-18')).toEqual({ never: [1], prefer: [] })
    expect(ids({ subject: 'Physics' }, '2026-12-18')).toEqual({ never: [], prefer: [] })
    expect(ids({ minutes: 40 }, '2026-12-16')).toEqual({ never: [2], prefer: [] })
    expect(ids({ minutes: 30 }, '2026-12-16')).toEqual({ never: [], prefer: [] })
    expect(ids({ subject: 'Physics' }, '2026-12-19')).toEqual({ never: [], prefer: [3] })
  })

  it('skips invalid stored conditions and actions', () => {
    const rules = [
      { id: 1, action: 'never', condition: 'this is ( broken', remark: '' },
      { id: 2, action: 'never', condition: 'task.constructor == "x"', remark: '' },
      { id: 3, action: 'bogus', condition: 'day.minutes > 0', remark: '' },
      { id: 4, action: 'avoid', condition: 'day.minutes > 0', remark: '' }
    ] as AgendaRule[]
    const r = evaluateRules(task(), TODAY, s, rules)
    expect(r.never).toEqual([])
    expect(r.prefer).toEqual([])
    expect(r.avoid.map((x) => x.id)).toEqual([4])
  })
})
