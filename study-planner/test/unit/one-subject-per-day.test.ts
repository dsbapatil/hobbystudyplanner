import { beforeEach, describe, expect, it } from 'vitest'
import type { IsoDate, ScheduleSnapshot, StudentSettings } from '../../shared/types/planner'
import { addDays, dateRange } from '../../shared/utils/dates'
import { findOptions } from '../../shared/utils/replan'
import { assignTopics, planWithRevision } from '../../shared/utils/exam-plan'
import { validateAiPlan } from '../../shared/utils/exam-plan-ai'
import { checkExamPlanRules } from '../../shared/utils/hand-edit'
import { findFirstFreeDate } from '../../shared/utils/slots'
import { DEFAULT_STUDENT_SETTINGS, dayBudgetMinutes, dayLoadMinutes, isRevisionName, isVocabName, taskType } from '../../shared/utils/workload'
import { exam, item, resetIds, snap } from './helpers'

beforeEach(resetIds)

const EXAMS: Array<[string, IsoDate]> = [
  ['Maths', '2027-01-11'], ['History', '2027-01-11'], ['English', '2027-01-12'], ['Dutch', '2027-01-13'],
  ['French', '2027-01-13'], ['Physics', '2027-01-14'], ['Biology', '2027-01-15']
]

/** Plans and saves the exams one after another, like the app does (plan -> confirm with its moves). */
function season(order: Array<[string, IsoDate]>, mode: 'local' | 'fallback' | 'ai', settings?: StudentSettings) {
  let s: ScheduleSnapshot = snap({ today: '2026-12-17', ...(settings ? { settings } : {}) })
  let id = 1
  order.forEach(([subject, examDate], n) => {
    const names = [1, 2, 3, 4].map((k) => `${subject} chapter ${k}`)
    const input = { subject, title: subject, examDate, topics: names.map((name) => ({ name })) }
    const ai = mode === 'ai' ? { items: names.map((_, index) => ({ index, date: dateRange(s.today, '2026-12-20')[index]!, estMinutes: 40 })), summary: null } : null
    const draft = mode === 'local' ? planWithRevision(names, input, s, 'en') : validateAiPlan(ai, input, s, 'en').draft
    const check = checkExamPlanRules({ ...draft, moves: draft.displaced?.map((m) => ({ itemId: m.itemId, toDate: m.toDate })) }, s)
    expect(check.droppedTopics).toEqual([])
    const examId = n + 1
    const moved = new Map(check.moves.map((m) => [m.id, m.date]))
    s = {
      ...s,
      exams: [...s.exams, exam({ id: examId, subject, title: subject, examDate })],
      items: [
        ...s.items.map((i) => (moved.has(i.id) ? { ...i, scheduledDate: moved.get(i.id)! } : i)),
        ...check.kept.map((k) => item({
          ...k,
          id: id++,
          subject,
          kind: isRevisionName(k.topicOrSection) ? 'revision' : isVocabName(k.topicOrSection) ? 'vocab' : 'exam_prep',
          examId
        }))
      ]
    }
  })
  return s
}

function summary(s: ScheduleSnapshot) {
  const days = [...new Set(s.items.map((i) => i.scheduledDate))].sort()
  const prep = s.items.filter((i) => taskType(i.topicOrSection) !== 'vocab')
  return {
    topics: prep.filter((i) => !isRevisionName(i.topicOrSection)).length,
    late: s.items.filter((i) => i.scheduledDate >= s.exams.find((e) => e.id === i.examId)!.examDate).length,
    vocabOutsideWindow: s.items.filter((i) => taskType(i.topicOrSection) === 'vocab').filter((i) => {
      const test = s.exams.find((e) => e.id === i.examId)!.examDate
      return i.scheduledDate < addDays(test, -21) || i.scheduledDate >= test
    }).map((i) => `${i.subject} ${i.scheduledDate}`),
    // A day over its normal budget is only allowed when it holds revision for two exams (they share the day before) and stays under the max session.
    overBudget: days.filter((d) => {
      const load = dayLoadMinutes(d, s)
      if (load <= dayBudgetMinutes(d, s)) return false
      const revisions = s.items.filter((i) => i.scheduledDate === d && (i.kind === 'revision' || isRevisionName(i.topicOrSection)))
      return revisions.length < 2 || load > DEFAULT_STUDENT_SETTINGS.maxSessionMinutes
    }),
    mixed: days.filter((d) => new Set(prep.filter((i) => !isRevisionName(i.topicOrSection) && i.scheduledDate === d).map((i) => i.subject)).size > 1),
    schedule: days.map((d) => {
      const on = s.items.filter((i) => i.scheduledDate === d)
      const parts = [...new Set(on.map((i) => i.subject))].map((sub) => {
        const own = on.filter((i) => i.subject === sub)
        const topics = own.filter((i) => taskType(i.topicOrSection) === 'topic').map((i) => i.topicOrSection.match(/\d+$/)![0])
        const label = [
          ...own.filter((i) => isRevisionName(i.topicOrSection)).map(() => 'REVISION'),
          ...(topics.length ? [topics.join('+')] : []),
          ...(own.some((i) => taskType(i.topicOrSection) === 'vocab') ? ['vocab'] : [])
        ]
        return `${sub} ${label.join(' ')}`
      })
      return `${d} ${String(dayLoadMinutes(d, s)).padStart(3)}/${dayBudgetMinutes(d, s)}  ${parts.join(', ')}`
    })
  }
}

describe('one subject per day: a whole exam week', () => {
  const cases = [
    ['in order', EXAMS, 'local'], ['in reverse order', [...EXAMS].reverse(), 'local'],
    ['in order, model unavailable', EXAMS, 'fallback'], ['in reverse order, model unavailable', [...EXAMS].reverse(), 'fallback'],
    ['in order, model spreads and mixes', EXAMS, 'ai']
  ] as const
  it.each(cases)('%s', (name, order, mode) => {
    const r = summary(season([...order], mode))
    if (process.env.SHOW_SCHEDULE) console.log(`--- ${name}: ${r.mixed.length} mixed days\n${r.schedule.join('\n')}`)
    expect(r.topics).toBe(28)
    expect(r.late).toBe(0)
    expect(r.overBudget).toEqual([])
    expect(r.mixed).toEqual([])
    expect(r.vocabOutsideWindow).toEqual([])
    const s = season([...order], mode)
    const topics = s.items.filter((i) => taskType(i.topicOrSection) === 'topic')
    expect(topics.filter((i) => ['12-25', '12-26', '01-01'].includes(i.scheduledDate.slice(5)))).toEqual([])
    for (const e of s.exams) {
      const days = topics.filter((i) => i.examId === e.id).map((i) => i.scheduledDate).sort()
      // Two sessions of two topics, spread out (a whole season of 7 exams leaves few pure days, so 4 days is the floor).
      expect(new Set(days).size, `${e.subject} ${days}`).toBeGreaterThanOrEqual(2)
      for (const d of new Set(days)) expect(days.filter((x) => x === d).length).toBeLessThanOrEqual(2)
      expect(Date.parse(days.at(-1)!) - Date.parse(days[0]!), `${e.subject} ${days}`).toBeGreaterThanOrEqual(4 * 86_400_000)
      const revision = s.items.find((i) => i.examId === e.id && isRevisionName(i.topicOrSection))!.scheduledDate
      expect([addDays(e.examDate, -1), addDays(e.examDate, -2)]).toContain(revision)
    }
    const vocab = s.items.filter((i) => taskType(i.topicOrSection) === 'vocab')
    expect(new Set(vocab.map((i) => `${i.subject} ${i.scheduledDate}`)).size).toBe(vocab.length)
    for (const e of s.exams.filter((e) => ['English', 'Dutch', 'French'].includes(e.subject))) {
      expect(vocab.some((i) => i.examId === e.id && i.scheduledDate >= addDays(e.examDate, -5)), e.subject).toBe(true)
    }
  })
  if (process.env.SHOW_SCHEDULE) {
    it('measures', () => {
      console.log(`mixed days with the switch off: ${summary(season(EXAMS, 'local', { oneSubjectPerDay: 0 })).mixed.length}`)
      const s = season(EXAMS, 'local')
      const t0 = performance.now()
      findOptions(s, [{ dates: ['2026-12-22'] }])
      console.log(`replan of ${s.items.length} items: ${Math.round(performance.now() - t0)} ms`)
    }, 120_000)
  }
  it('two tests on the same date both get their revision on the day before', () => {
    const s = season(EXAMS.slice(0, 2), 'local')
    expect(s.items.filter((i) => i.kind === 'revision').map((i) => i.scheduledDate)).toEqual(['2027-01-10', '2027-01-10'])
  })
  it('switched off, topics are spread one by one as before', () => {
    const s = season(EXAMS.slice(0, 1), 'local', { oneSubjectPerDay: false })
    expect(new Set(s.items.filter((i) => i.kind === 'exam_prep').map((i) => i.scheduledDate)).size).toBe(4)
  })
  it('switched on, one exam’s four topics are two sessions of two, spread towards the test', () => {
    const s = season(EXAMS.slice(0, 1), 'local')
    const days = s.items.filter((i) => taskType(i.topicOrSection) === 'topic').map((i) => i.scheduledDate)
    expect(days).toHaveLength(4)
    expect(new Set(days).size).toBe(2)
    expect(days[0]).toBe(days[1])
    expect(days[2]).toBe(days[3])
    expect(Date.parse(days[2]!) - Date.parse(days[0]!)).toBeGreaterThanOrEqual(4 * 86_400_000)
  })
})

describe('one subject per day: single tasks and regrouping', () => {
  const maths = exam({ id: 1, subject: 'Maths', examDate: '2026-12-18' })
  const french = exam({ id: 2, subject: 'French', examDate: '2026-12-18' })
  const prep = (date: IsoDate, subject = 'Maths', examId = 1) => item({ kind: 'exam_prep', subject, examId, scheduledDate: date })
  it('a new task joins its own subject’s day', () => {
    const s = snap({ exams: [maths, french], items: [prep('2026-12-16', 'French', 2)] })
    expect(findFirstFreeDate({ kind: 'exam_prep', examId: 2 }, s)).toBe('2026-12-16')
  })
  it('a free day of another subject’s test eve beats a lighter mixed day', () => {
    const items = [prep('2026-12-14'), prep('2026-12-15'), prep('2026-12-16')]
    const s = snap({ exams: [maths, exam({ id: 3, subject: 'History', examDate: '2026-12-19' }), { ...french, examDate: '2026-12-20' }], items })
    expect(['2026-12-14', '2026-12-15', '2026-12-16']).not.toContain(findFirstFreeDate({ kind: 'exam_prep', examId: 2 }, s))
  })
  it('other prep is moved together to free a day for the new exam', () => {
    const items = [prep('2026-12-14'), prep('2026-12-15'), prep('2026-12-16')]
    const s = snap({ exams: [maths], items })
    const res = assignTopics(['a', 'b'], { subject: 'History', title: 'H', examDate: '2026-12-17' }, s)
    expect(res.regrouped).toHaveLength(1)
    expect(res.regrouped[0]!.reason).toBe('regroup')
    expect(new Set(res.assigned.map((a) => a.date))).toEqual(new Set([res.regrouped[0]!.fromDate]))
  })
})
