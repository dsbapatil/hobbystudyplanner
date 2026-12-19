import { beforeEach, describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en.json'
import nl from '../../i18n/locales/nl.json'
import type { HomeEvent, HomeState } from '../../shared/types/planner'
import { sanitizeDraft } from '../../shared/utils/exam-plan'
import { filterItemsByScope, initialHome, overdueExamPrep, resolveHome } from '../../shared/utils/home'
import { TODAY, collectKeys, exam, hasKey, item, keyOf, resetIds, snap } from './helpers'

beforeEach(resetIds)
const YESTERDAY = '2026-12-13'
const start = () => initialHome(TODAY)
const run = (event: HomeEvent, state: HomeState, snapshot = snap()) => resolveHome(event, state, snapshot)
const overdue = () => snap({ exams: [exam({ examDate: '2026-12-21' })], items: [item({ scheduledDate: YESTERDAY, kind: 'exam_prep', examId: 1 })] })

describe('resolveHome: opened', () => {
  it('a normal day has no banner', () => {
    expect(run({ type: 'opened' }, start())).toEqual({ focusDate: TODAY, banner: null, assistantPrompt: null })
  })
  it('a rest day says so', () => {
    const s = snap({ overrides: [{ date: TODAY, dayType: 'rest', session: 'normal' }] })
    expect(keyOf(run({ type: 'opened' }, start(), s).banner)).toBe('banner.restDay')
  })
  it('a vacation day says so', () => {
    const s = snap({ overrides: [{ date: TODAY, dayType: 'vacation', session: 'normal' }] })
    expect(keyOf(run({ type: 'opened' }, start(), s).banner)).toBe('banner.vacationMode')
  })
  it('a finished day shows the streak and a prompt', () => {
    const s = snap({ items: [item({ status: 'done' })] })
    const r = run({ type: 'opened' }, start(), s)
    expect(r.banner).toEqual({ key: 'banner.dayComplete', params: { streak: expect.any(Number) } })
    expect(keyOf(r.assistantPrompt)).toBe('assistant.dayComplete')
  })
  it('overdue exam prep wins over everything and names the next exam', () => {
    const r = run({ type: 'opened' }, start(), overdue())
    expect(r.banner).toEqual({ key: 'banner.behindExam', params: { count: 1, examSubject: 'Maths', examDate: '2026-12-21' } })
    expect(keyOf(r.assistantPrompt)).toBe('assistant.pickPlan')
  })
  it('overdue homework is parked, so it does not count as behind', () => {
    const s = snap({ items: [item({ scheduledDate: YESTERDAY })] })
    expect(run({ type: 'opened' }, start(), s).banner).toBeNull()
    expect(overdueExamPrep(s)).toEqual([])
  })
})

describe('exam prep without a day', () => {
  it('counts as work to catch up on until its exam has passed', () => {
    const s = overdue()
    const left = { ...s.items[0]!, status: 'spillover' as const }
    expect(overdueExamPrep({ ...s, items: [left] })).toEqual([left])
    expect(overdueExamPrep({ ...s, today: '2026-12-21', items: [left] })).toEqual([])
  })
})

describe('resolveHome: events', () => {
  it('picking a date moves the focus and judges that day', () => {
    const s = snap({ overrides: [{ date: '2026-12-16', dayType: 'rest', session: 'normal' }] })
    const r = run({ type: 'date_selected', date: '2026-12-16' }, start(), s)
    expect(r.focusDate).toBe('2026-12-16')
    expect(keyOf(r.banner)).toBe('banner.restDay')
  })
  it('saving a plan or an exam shows a confirmation when nothing is overdue', () => {
    expect(keyOf(run({ type: 'plan_saved', what: 'plan' }, start()).banner)).toBe('banner.planUpdated')
    expect(keyOf(run({ type: 'plan_saved', what: 'exam' }, start()).banner)).toBe('banner.examSaved')
  })
  it('but overdue work still comes first', () => {
    expect(keyOf(run({ type: 'plan_saved', what: 'plan' }, start(), overdue()).banner)).toBe('banner.behindExam')
  })
  it('a session change says whether the day is normal or longer', () => {
    expect(keyOf(run({ type: 'day_session_changed', date: TODAY, session: 'normal' }, start()).banner)).toBe('banner.normalDay')
    expect(keyOf(run({ type: 'day_session_changed', date: TODAY, session: 'extended' }, start()).banner)).toBe('banner.extendedDay')
  })
  it('progress keeps the day and only cheers', () => {
    const cur = { ...start(), focusDate: '2026-12-16' }
    expect(run({ type: 'progress_made' }, cur)).toEqual({ ...cur, banner: { key: 'banner.madeProgress' } })
  })
  it('a task change re-judges the focus day and clears a stale banner', () => {
    const cur = { ...start(), banner: { key: 'banner.madeProgress' } }
    expect(run({ type: 'task_changed' }, cur).banner).toBeNull()
  })
  it('an agent reply sets the assistant text and may move the focus', () => {
    const r = run({ type: 'agent_reply', replyText: 'Hoi!', focusDate: '2026-12-18' }, start())
    expect(r).toMatchObject({ focusDate: '2026-12-18', assistantPrompt: { text: 'Hoi!' } })
    expect(run({ type: 'agent_reply', replyText: 'Hoi!' }, start())).toEqual({ ...start(), assistantPrompt: { text: 'Hoi!' } })
  })
})

describe('filterItemsByScope', () => {
  const bio = item({ subject: 'Biology', examId: 1 })
  const math = item({ subject: 'Maths', examId: 2 })
  it('filters by subject (case-insensitive) or exam, and passes everything without a scope', () => {
    expect(filterItemsByScope([bio, math], { subject: ' biology ' })).toEqual([bio])
    expect(filterItemsByScope([bio, math], { examId: 2 })).toEqual([math])
    expect(filterItemsByScope([bio, math], {})).toEqual([bio, math])
  })
})

describe('sanitizeDraft', () => {
  it('keeps every date that obeys the hard rules (no item cap) and nulls the rest', () => {
    const d = { subject: 'Bio', title: 'T', examDate: '2026-12-18', items: [1, 2, 3, 4].map((n) => ({ topicOrSection: `${n}`, scheduledDate: '2026-12-15' as string | null })) }
    expect(sanitizeDraft(d, snap()).items.map((i) => i.scheduledDate)).toEqual(['2026-12-15', '2026-12-15', '2026-12-15', '2026-12-15'])
    const late = { ...d, items: [...d.items, { topicOrSection: 'late', scheduledDate: '2026-12-18' as string | null }, { topicOrSection: 'past', scheduledDate: '2026-12-10' as string | null }] }
    expect(sanitizeDraft(late, snap()).items.slice(-2).map((i) => i.scheduledDate)).toEqual([null, null])
  })
})

describe('translations', () => {
  it('every key the home rules can emit exists in en and nl', () => {
    const s = overdue()
    const keys = collectKeys([
      run({ type: 'opened' }, start(), s),
      run({ type: 'opened' }, start(), snap({ items: [item({ status: 'done' })] })),
      run({ type: 'opened' }, start(), snap({ overrides: [{ date: TODAY, dayType: 'rest', session: 'normal' }] })),
      run({ type: 'opened' }, start(), snap({ overrides: [{ date: TODAY, dayType: 'vacation', session: 'normal' }] })),
      run({ type: 'plan_saved', what: 'plan' }, start()),
      run({ type: 'plan_saved', what: 'exam' }, start()),
      run({ type: 'progress_made' }, start()),
      run({ type: 'day_session_changed', date: TODAY, session: 'normal' }, start()),
      run({ type: 'day_session_changed', date: TODAY, session: 'max' }, start())
    ])
    for (const k of ['error.in_past', 'error.homework_window', 'error.revision_day_only', 'error.task_too_long', 'error.after_exam_deadline', 'error.exam_missing', 'error.not_allowed', 'banner.nothingToMove']) keys.add(k)
    expect(keys.size).toBeGreaterThan(8)
    for (const k of keys) {
      expect(hasKey('en', k), `en: ${k}`).toBe(true)
      expect(hasKey('nl', k), `nl: ${k}`).toBe(true)
    }
  })
  it('en and nl define the same keys with the same placeholders', () => {
    const flat = (o: any, p = ''): Record<string, string> =>
      Object.entries(o).reduce((a, [k, v]) => (typeof v === 'string' ? { ...a, [p + k]: v } : { ...a, ...flat(v, `${p}${k}.`) }), {})
    const fe = flat(en)
    const fn = flat(nl)
    expect(Object.keys(fn).sort()).toEqual(Object.keys(fe).sort())
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort()
    for (const k of Object.keys(fe)) expect(ph(fn[k]!), k).toEqual(ph(fe[k]!))
  })
})
