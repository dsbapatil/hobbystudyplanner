import { beforeEach, describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en.json'
import nl from '../../i18n/locales/nl.json'
import type { ReshuffleOption, SurfaceEvent, SurfaceState } from '../../shared/types/planner'
import {
  applySurfacePatch,
  filterItemsByScope,
  hasActiveScopeFilter,
  initialSurface,
  resolveSurface,
  sanitizeDraft,
  validatePosture
} from '../../shared/utils/surface'
import { buildReshuffleOptions, validateMoves } from '../../shared/utils/reshuffle'
import { TODAY, collectKeys, exam, hasKey, item, keyOf, resetIds, snap } from './helpers'

beforeEach(resetIds)
const Y = '2026-12-13'
const normal = () => initialSurface(TODAY)
const behindItems = () => [item({ scheduledDate: Y, category: 'exam_prep', examId: 1, subject: 'Maths' })]
const behindSnap = () => snap({ exams: [exam({ examDate: '2026-12-21' })], items: behindItems() })
const behindState = () => applySurfacePatch(normal(), resolveSurface({ source: 'app', type: 'app_opened' }, normal(), behindSnap()))
const draft = (): SurfaceState => ({ ...normal(), mode: 'exam_planning', primaryWidgets: ['syllabus_draft'] })
const opened = { source: 'app', type: 'app_opened' } as const

describe('app_opened', () => {
  it('normal day when nothing is wrong', () => {
    const p = resolveSurface(opened, normal(), snap({ items: [item()] }))
    expect(p.mode).toBe('normal_day')
    expect(p.bannerMessage).toBeNull()
  })
  it('behind schedule with overdue exam prep and next exam info', () => {
    const p = resolveSurface(opened, normal(), behindSnap())
    expect(p.mode).toBe('behind_schedule')
    expect(p.bannerMessage).toEqual({ key: 'banner.behindExam', params: { count: 1, examSubject: 'Maths', examDate: '2026-12-21' } })
    expect(p.activePayload?.reshuffleOptions?.length).toBeGreaterThan(0)
    expect(p.primaryWidgets).toContain('reshuffle_picker')
  })
  it('behind banner without exam', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-10' })], items: [item({ scheduledDate: Y, category: 'exam_prep', examId: 1 })] })
    expect(resolveSurface(opened, normal(), s).bannerMessage).toEqual({ key: 'banner.behind', params: { count: 1 } })
  })
  it('overdue homework alone does not trigger behind (it is auto-parked)', () => {
    expect(resolveSurface(opened, normal(), snap({ items: [item({ scheduledDate: Y })] })).mode).toBe('normal_day')
  })
  it('vacation mode on a vacation focus day; weekends stay normal', () => {
    const wk = resolveSurface(opened, normal(), snap({ today: '2026-12-19' }))
    expect(wk).toMatchObject({ mode: 'normal_day', bannerMessage: null })
    const vac = resolveSurface(opened, normal(), snap({ overrides: [{ date: TODAY, dayType: 'vacation', maxSlots: 3 }] }))
    expect(vac).toMatchObject({ mode: 'vacation_mode', bannerMessage: { key: 'banner.vacationMode' } })
  })
  it('day complete with streak', () => {
    const p = resolveSurface(opened, normal(), snap({ items: [item({ status: 'done' })] }))
    expect(p).toMatchObject({ mode: 'day_complete', bannerMessage: { key: 'banner.dayComplete', params: { streak: 1 } }, assistantPrompt: { key: 'assistant.dayComplete' } })
  })
})

describe('item events', () => {
  it('item_done completes the day', () => {
    const p = resolveSurface({ source: 'app', type: 'item_done', itemId: 1 }, normal(), snap({ items: [item({ status: 'done' })] }))
    expect(p.mode).toBe('day_complete')
  })
  it('item events never replace an open exam draft', () => {
    for (const type of ['item_done', 'item_moved', 'item_added', 'item_deleted', 'day_completed'] as const) {
      expect(resolveSurface({ source: 'app', type, itemId: 1, date: TODAY } as SurfaceEvent, draft(), snap())).toEqual({})
    }
  })
  it('refreshes an open reshuffle and closes it when resolved', () => {
    const s = behindSnap()
    const cur = applySurfacePatch(normal(), resolveSurface(opened, normal(), s))
    const id = s.items[0]!.id
    const still = resolveSurface({ source: 'app', type: 'item_moved', itemId: id }, cur, s)
    expect(still.mode).toBe('behind_schedule')
    const fixed = snap({ exams: [exam()], items: [{ ...s.items[0]!, status: 'done' }] })
    expect(resolveSurface({ source: 'app', type: 'item_done', itemId: id }, cur, fixed)).toMatchObject({ mode: 'normal_day', bannerMessage: { key: 'banner.allCaughtUp' } })
  })
  it('day_full only sets a banner', () => {
    expect(resolveSurface({ source: 'app', type: 'day_full', date: '2026-12-15' }, normal(), snap())).toEqual({
      bannerMessage: { key: 'banner.dayFull', params: { date: '2026-12-15' } }
    })
  })
  it('reshuffle_applied and exam_saved re-evaluate with a calm banner', () => {
    expect(resolveSurface({ source: 'app', type: 'reshuffle_applied' }, behindState(), snap({ items: [item()] })).bannerMessage).toEqual({ key: 'banner.planUpdated' })
    expect(resolveSurface({ source: 'app', type: 'exam_saved' }, draft(), snap({ items: [item()] })).bannerMessage).toEqual({ key: 'banner.examSaved' })
    expect(resolveSurface({ source: 'app', type: 'exam_saved' }, draft(), behindSnap()).mode).toBe('behind_schedule')
  })
})

describe('human actions', () => {
  it('date_selected changes focus; keeps an open decision', () => {
    expect(resolveSurface({ source: 'human', type: 'date_selected', date: '2026-12-16' }, normal(), snap())).toMatchObject({ mode: 'normal_day', focusDate: '2026-12-16' })
    expect(resolveSurface({ source: 'human', type: 'date_selected', date: '2026-12-16' }, draft(), snap())).toEqual({ focusDate: '2026-12-16' })
    expect(resolveSurface({ source: 'human', type: 'date_selected', date: '2026-12-19' }, normal(), snap()).mode).toBe('normal_day')
    expect(
      resolveSurface(
        { source: 'human', type: 'date_selected', date: '2026-12-19' },
        normal(),
        snap({ overrides: [{ date: '2026-12-19', dayType: 'vacation', maxSlots: 3 }] })
      ).mode
    ).toBe('vacation_mode')
  })
  it('day_type_toggled re-evaluates, except during exam planning', () => {
    expect(resolveSurface({ source: 'human', type: 'day_type_toggled', date: TODAY }, normal(), behindSnap()).mode).toBe('behind_schedule')
    expect(resolveSurface({ source: 'human', type: 'day_type_toggled', date: TODAY }, draft(), behindSnap())).toEqual({ focusDate: TODAY })
  })
  it('add_exam_clicked opens the draft', () => {
    expect(resolveSurface({ source: 'human', type: 'add_exam_clicked' }, normal(), snap())).toMatchObject({
      mode: 'exam_planning', bannerMessage: { key: 'banner.newExam' }, assistantPrompt: { key: 'assistant.pasteTopics' },
      primaryWidgets: ['syllabus_draft'], secondaryWidgets: []
    })
  })
  it('didnt_finish_clicked moves only today\'s pending exam prep, from tomorrow', () => {
    const hw = item()
    const prep = item({ category: 'next_day_prep' })
    const ep = item({ category: 'exam_prep', examId: 1 })
    const p = resolveSurface({ source: 'human', type: 'didnt_finish_clicked' }, normal(), snap({ exams: [exam()], items: [hw, prep, ep] }))
    expect(p.mode).toBe('behind_schedule')
    expect(p.bannerMessage).toEqual({ key: 'banner.didntFinish' })
    expect(p.activePayload?.targetItemIds).toEqual([ep.id])
    expect(p.activePayload?.reshuffleOptions?.[0]?.moves[0]?.newDate).toBe('2026-12-15')
  })
  it('didnt_finish_clicked with nothing to move', () => {
    const s = snap({ items: [item(), item({ category: 'exam_prep', examId: 1, status: 'done' })], exams: [exam()] })
    expect(resolveSurface({ source: 'human', type: 'didnt_finish_clicked' }, normal(), s)).toEqual({ bannerMessage: { key: 'banner.nothingToMove' } })
  })
  it('dismissals go back to the calm default', () => {
    expect(resolveSurface({ source: 'human', type: 'draft_dismissed' }, draft(), snap()).mode).toBe('normal_day')
    expect(resolveSurface({ source: 'human', type: 'reshuffle_dismissed' }, behindState(), behindSnap()).mode).toBe('normal_day')
  })
})

describe('agent_intent', () => {
  const agent = (p: Partial<Extract<SurfaceEvent, { type: 'agent_intent' }>>): SurfaceEvent => ({ source: 'agent', type: 'agent_intent', replyText: 'Hoi!', ...p })

  it('plain reply sets the assistant text only', () => {
    expect(resolveSurface(agent({}), normal(), snap())).toEqual({ assistantPrompt: { text: 'Hoi!' } })
  })
  it('ignores disallowed modes', () => {
    for (const targetMode of ['day_complete', 'vacation_mode'] as const) {
      expect(resolveSurface(agent({ targetMode }), normal(), snap())).toEqual({ assistantPrompt: { text: 'Hoi!' } })
    }
  })
  it('exam_planning without a draft is just a reply', () => {
    expect(resolveSurface(agent({ targetMode: 'exam_planning' }), normal(), snap())).toEqual({ assistantPrompt: { text: 'Hoi!' } })
  })
  it('exam_planning sanitizes draft dates', () => {
    const syllabusDraft = {
      subject: 'Bio', title: 'T', examDate: '2026-12-18',
      items: [
        { topicOrSection: 'ok', scheduledDate: '2026-12-15' },
        { topicOrSection: 'past', scheduledDate: '2026-12-10' },
        { topicOrSection: 'exam day', scheduledDate: '2026-12-18' },
        { topicOrSection: 'none', scheduledDate: null }
      ]
    }
    const p = resolveSurface(agent({ targetMode: 'exam_planning', payload: { syllabusDraft } }), normal(), snap())
    expect(p.mode).toBe('exam_planning')
    expect(p.bannerMessage).toEqual({ key: 'banner.agentDraft', params: { subject: 'Bio' } })
    expect(p.activePayload?.syllabusDraft?.items.map((i) => i.scheduledDate)).toEqual(['2026-12-15', null, null, null])
  })
  it('sanitizeDraft enforces the daily cap across draft items', () => {
    const d = { subject: 'Bio', title: 'T', examDate: '2026-12-18', items: [1, 2, 3, 4].map((n) => ({ topicOrSection: `${n}`, scheduledDate: '2026-12-15' as string | null })) }
    expect(sanitizeDraft(d, snap()).items.map((i) => i.scheduledDate)).toEqual(['2026-12-15', '2026-12-15', '2026-12-15', null])
  })
  it('behind_schedule keeps valid agent options and drops invalid ones', () => {
    const s = behindSnap()
    const id = s.items[0]!.id
    const good: ReshuffleOption = { id: 'a', strategy: 'custom', title: { text: 'Good' }, description: { text: 'd' }, moves: [{ itemId: id, newDate: '2026-12-16', newStatus: 'pending' }], unplacedItemIds: [] }
    const bad: ReshuffleOption = { ...good, id: 'b', moves: [{ itemId: id, newDate: '2026-12-21', newStatus: 'pending' }] }
    const p = resolveSurface(agent({ targetMode: 'behind_schedule', payload: { reshuffleOptions: [good, bad] } }), normal(), s)
    expect(p.mode).toBe('behind_schedule')
    expect(p.activePayload?.reshuffleOptions?.map((o) => o.id)).toEqual(['a'])
    expect(p.activePayload?.targetItemIds).toEqual([id])
    expect(p.bannerMessage).toEqual({ key: 'banner.agentReshuffle' })
    expect(p.assistantPrompt).toEqual({ text: 'Hoi!' })
  })
  it('falls back to deterministic options when all agent options are invalid', () => {
    const s = behindSnap()
    const bad: ReshuffleOption = { id: 'b', strategy: 'custom', title: { text: 'x' }, description: { text: 'x' }, moves: [{ itemId: s.items[0]!.id, newDate: '2026-12-21', newStatus: 'pending' }], unplacedItemIds: [] }
    const p = resolveSurface(agent({ targetMode: 'behind_schedule', payload: { reshuffleOptions: [bad] } }), normal(), s)
    expect(p.activePayload?.reshuffleOptions).toEqual(buildReshuffleOptions(s, { itemIds: [s.items[0]!.id], from: TODAY }))
    expect(p.activePayload?.reshuffleOptions?.every((o) => validateMoves(o.moves, s).invalid.length === 0)).toBe(true)
  })
  it('behind_schedule with nothing to reshuffle is just a reply', () => {
    expect(resolveSurface(agent({ targetMode: 'behind_schedule' }), normal(), snap())).toEqual({ assistantPrompt: { text: 'Hoi!' } })
  })
  it('normal_day returns to the calm default with the reply', () => {
    const p = resolveSurface(agent({ targetMode: 'normal_day' }), draft(), snap({ items: [item()] }))
    expect(p).toMatchObject({ mode: 'normal_day', assistantPrompt: { text: 'Hoi!' } })
  })
  it('focusDate shifts the calendar focus without needing a mode', () => {
    const p = resolveSurface(agent({ focusDate: '2026-12-18' }), normal(), snap())
    expect(p).toMatchObject({ mode: 'normal_day', focusDate: '2026-12-18', assistantPrompt: { text: 'Hoi!' } })
  })
  it('openExamWizard opens the blank exam wizard when requested by show_widget', () => {
    const p = resolveSurface(agent({ targetMode: 'exam_planning', openExamWizard: true }), normal(), snap())
    expect(p).toMatchObject({ mode: 'exam_planning', bannerMessage: { key: 'banner.newExam' }, assistantPrompt: { text: 'Hoi!' } })
    expect(p.activePayload).toBeUndefined()
  })
})

describe('scope and next_step posture', () => {
  it('filterItemsByScope filters by subject (case-insensitive) or examId', () => {
    const bio = item({ subject: 'Biology', examId: 1 })
    const math = item({ subject: 'Maths', examId: 2 })
    expect(filterItemsByScope([bio, math])).toEqual([bio, math])
    expect(filterItemsByScope([bio, math], { subject: 'biology' })).toEqual([bio])
    expect(filterItemsByScope([bio, math], { examId: 2 })).toEqual([math])
    expect(hasActiveScopeFilter(undefined)).toBe(false)
    expect(hasActiveScopeFilter({ spotlightTaskId: bio.id })).toBe(false)
    expect(hasActiveScopeFilter({ subject: 'Biology' })).toBe(true)
    expect(hasActiveScopeFilter({ examId: 2 })).toBe(true)
  })

  it('next_step_clicked focuses one pending task and hides the calendar', () => {
    const a = item({ subject: 'Biology' })
    const b = item({ subject: 'Maths' })
    const s = snap({ items: [a, b] })
    const p = resolveSurface({ source: 'human', type: 'next_step_clicked' }, normal(), s)
    expect(p.mode).toBe('next_step')
    expect(p.primaryWidgets).toEqual(['next_step_card'])
    expect(p.secondaryWidgets).toEqual([])
    expect(p.scope?.spotlightTaskId).toBe(a.id)
    expect(p.composed).toEqual({ reason: { key: 'banner.nextStep' }, source: 'human' })
  })

  it('next_step_clicked shows a calm banner when no pending items exist', () => {
    const s = snap({ items: [item({ status: 'done' })] })
    const p = resolveSurface({ source: 'human', type: 'next_step_clicked' }, normal(), s)
    expect(p).toEqual({ bannerMessage: { key: 'banner.nothingToFocus' } })
  })

  it('next_step_switched and item_progress keep the student in next_step', () => {
    const a = item({ subject: 'Biology' })
    const b = item({ subject: 'Maths' })
    const s = snap({ items: [a, b] })
    const cur = applySurfacePatch(normal(), resolveSurface({ source: 'human', type: 'next_step_clicked' }, normal(), s))

    const switched = resolveSurface({ source: 'human', type: 'next_step_switched', taskId: b.id }, cur, s)
    expect(switched.mode).toBe('next_step')
    expect(switched.scope?.spotlightTaskId).toBe(b.id)

    const prog = resolveSurface({ source: 'app', type: 'item_progress', itemId: b.id }, cur, s)
    expect(prog).toEqual({ bannerMessage: { key: 'banner.madeProgress' } })
  })

  it('item_done in next_step advances to the next pending task, then completes the day', () => {
    const a = item({ subject: 'Biology' })
    const b = item({ subject: 'Maths' })
    const s1 = snap({ items: [a, b] })
    const cur = applySurfacePatch(normal(), resolveSurface({ source: 'human', type: 'next_step_clicked' }, normal(), s1))

    const s2 = snap({ items: [{ ...a, status: 'done' }, b] })
    const afterFirst = resolveSurface({ source: 'app', type: 'item_done', itemId: a.id }, cur, s2)
    expect(afterFirst.mode).toBe('next_step')
    expect(afterFirst.scope?.spotlightTaskId).toBe(b.id)

    const cur2 = applySurfacePatch(cur, afterFirst)
    const s3 = snap({ items: [{ ...a, status: 'done' }, { ...b, status: 'done' }] })
    const afterLast = resolveSurface({ source: 'app', type: 'day_completed', date: TODAY }, cur2, s3)
    expect(afterLast.mode).toBe('day_complete')
    expect(afterLast.scope).toBeUndefined()
    expect(afterLast.composed).toBeUndefined()
  })

  it('scope_changed, scope_cleared, layout_reset, and app_opened manage scope cleanly', () => {
    const a = item({ subject: 'Biology' })
    const s = snap({ items: [a] })
    const scoped = applySurfacePatch(normal(), resolveSurface({ source: 'human', type: 'scope_changed', scope: { subject: 'Biology' } }, normal(), s))
    expect(scoped.scope).toEqual({ subject: 'Biology' })

    // Selecting another date keeps subject scope so the student can inspect other days.
    const movedDate = resolveSurface({ source: 'human', type: 'date_selected', date: '2026-12-16' }, scoped, s)
    expect(movedDate.scope).toEqual({ subject: 'Biology' })

    // Clearing scope removes it.
    expect(resolveSurface({ source: 'human', type: 'scope_cleared' }, scoped, s)).toEqual({ scope: undefined })

    // layout_reset and app_opened clear next_step and composed state.
    const ns = applySurfacePatch(normal(), resolveSurface({ source: 'human', type: 'next_step_clicked' }, normal(), s))
    const reset = resolveSurface({ source: 'human', type: 'layout_reset' }, ns, s)
    expect(reset.mode).toBe('normal_day')
    expect(reset.scope).toBeUndefined()
    expect(reset.composed).toBeUndefined()

    const reopened = resolveSurface(opened, ns, s)
    expect(reopened.mode).toBe('normal_day')
    expect(reopened.scope).toBeUndefined()
    expect(reopened.composed).toBeUndefined()
  })

  it('rest_day posture activates on a 0-slot day and day_capacity_changed updates banner', () => {
    const restSnap = snap({ overrides: [{ date: TODAY, dayType: 'school', maxSlots: 0 }], items: [item()] })
    const p = resolveSurface(opened, normal(), restSnap)
    expect(p.mode).toBe('rest_day')
    expect(p.bannerMessage).toEqual({ key: 'banner.restDay' })
    expect(p.composed).toEqual({ reason: { key: 'banner.restDay' }, source: 'rule' })

    const light = resolveSurface({ source: 'human', type: 'day_capacity_changed', date: TODAY, maxSlots: 1 }, normal(), snap({ overrides: [{ date: TODAY, dayType: 'school', maxSlots: 1 }] }))
    expect(light.mode).toBe('normal_day')
    expect(light.bannerMessage).toEqual({ key: 'banner.lightDay' })

    const norm = resolveSurface({ source: 'human', type: 'day_capacity_changed', date: TODAY, maxSlots: 3 }, normal(), snap())
    expect(norm.mode).toBe('normal_day')
    expect(norm.bannerMessage).toEqual({ key: 'banner.normalDay' })
  })

  it('focus_clicked hides calendar and stays active across item_done/date_selected', () => {
    const a = item({ subject: 'Biology' })
    const b = item({ subject: 'Maths' })
    const s = snap({ items: [a, b] })
    const focused = applySurfacePatch(normal(), resolveSurface({ source: 'human', type: 'focus_clicked' }, normal(), s))
    expect(focused.mode).toBe('focus')
    expect(focused.primaryWidgets).toEqual(['today_checklist'])
    expect(focused.secondaryWidgets).toEqual([])

    const afterOne = resolveSurface({ source: 'app', type: 'item_done', itemId: a.id }, focused, snap({ items: [{ ...a, status: 'done' }, b] }))
    expect(afterOne).toEqual({})

    const nextDay = resolveSurface({ source: 'human', type: 'date_selected', date: '2026-12-16' }, focused, s)
    expect(nextDay.mode).toBe('focus')
    expect(nextDay.focusDate).toBe('2026-12-16')
  })

  it('overdue escape hatch lets an overwhelmed student enter next_step or focus from behind_schedule', () => {
    const s = behindSnap()
    const behind = behindState()
    const escaped = resolveSurface({ source: 'human', type: 'next_step_clicked' }, behind, s)
    expect(escaped.mode).toBe('next_step')
    expect(escaped.scope?.spotlightTaskId).toBe(s.items[0]!.id)

    const escapedFocus = resolveSurface({ source: 'human', type: 'focus_clicked' }, behind, s)
    expect(escapedFocus.mode).toBe('focus')
    expect(escapedFocus.secondaryWidgets).toEqual([])
  })

  it('validatePosture accepts valid posture/scope and honestly drops invalid parts', () => {
    const ex = exam({ id: 1, examDate: '2026-12-20', subject: 'Maths' })
    const pastEx = exam({ id: 2, examDate: '2026-12-10', subject: 'History' })
    const pending = item({ subject: 'Maths', examId: ex.id })
    const doneItem = item({ subject: 'Maths', status: 'done' })
    const s = snap({ exams: [ex, pastEx], items: [pending, doneItem] })

    expect(validatePosture('behind_schedule', undefined, s)).toEqual({ ok: false, dropped: ['posture:behind_schedule'] })
    expect(validatePosture('next_step', { examId: ex.id, subject: 'maths', spotlightTaskId: pending.id }, s)).toEqual({
      ok: true,
      posture: 'next_step',
      scope: { examId: ex.id, subject: 'Maths', spotlightTaskId: pending.id },
      dropped: []
    })
    expect(validatePosture('focus', { examId: pastEx.id, subject: 'Unknown', spotlightTaskId: doneItem.id }, s)).toEqual({
      ok: true,
      posture: 'focus',
      scope: undefined,
      dropped: [`examId:${pastEx.id}`, 'subject:Unknown', `spotlightTaskId:${doneItem.id}`]
    })
  })
})

describe('translation keys', () => {
  it('every emitted UiText key exists in en.json and nl.json', () => {
    const exams = [exam({ examDate: '2026-12-22' })]
    const eps = [1, 2, 3].map(() => item({ scheduledDate: Y, category: 'exam_prep', examId: 1 }))
    const s = snap({ exams, items: eps })
    const doneS = snap({ items: [item({ status: 'done' })] })
    const patches = [
      resolveSurface(opened, normal(), s),
      resolveSurface(opened, normal(), snap({ today: '2026-12-19' })),
      resolveSurface(opened, normal(), snap({ overrides: [{ date: TODAY, dayType: 'vacation', maxSlots: 3 }] })),
      resolveSurface(opened, normal(), doneS),
      resolveSurface(opened, normal(), snap({ exams: [exam({ examDate: '2026-12-10' })], items: [item({ scheduledDate: Y, category: 'exam_prep', examId: 1 })] })),
      resolveSurface({ source: 'app', type: 'day_full', date: TODAY }, normal(), s),
      resolveSurface({ source: 'app', type: 'reshuffle_applied' }, normal(), snap()),
      resolveSurface({ source: 'app', type: 'exam_saved' }, normal(), snap()),
      resolveSurface({ source: 'app', type: 'item_done', itemId: 1 }, behindState(), snap({ items: [item({ status: 'done' })] })),
      resolveSurface({ source: 'human', type: 'add_exam_clicked' }, normal(), s),
      resolveSurface({ source: 'human', type: 'didnt_finish_clicked' }, normal(), snap()),
      resolveSurface({ source: 'human', type: 'didnt_finish_clicked' }, normal(), snap({ exams, items: [item({ category: 'exam_prep', examId: 1 })] })),
      resolveSurface({ source: 'human', type: 'next_step_clicked' }, normal(), snap({ items: [item()] })),
      resolveSurface({ source: 'human', type: 'next_step_clicked' }, normal(), snap()),
      resolveSurface({ source: 'human', type: 'focus_clicked' }, normal(), snap()),
      resolveSurface({ source: 'human', type: 'day_capacity_changed', date: TODAY, maxSlots: 0 }, normal(), snap({ overrides: [{ date: TODAY, dayType: 'school', maxSlots: 0 }] })),
      resolveSurface({ source: 'human', type: 'day_capacity_changed', date: TODAY, maxSlots: 1 }, normal(), snap()),
      resolveSurface({ source: 'human', type: 'day_capacity_changed', date: TODAY, maxSlots: 3 }, normal(), snap()),
      resolveSurface({ source: 'app', type: 'item_progress', itemId: 1 }, normal(), snap({ items: [item()] })),
      resolveSurface({ source: 'agent', type: 'agent_intent', replyText: 'x', targetMode: 'exam_planning', payload: { syllabusDraft: { subject: 'B', title: 't', examDate: '2026-12-18', items: [] } } }, normal(), s),
      resolveSurface({ source: 'agent', type: 'agent_intent', replyText: 'x', targetMode: 'behind_schedule' }, normal(), s)
    ]
    const keys = collectKeys(patches)
    // Also keys that come from rules / validation.
    const bad = validateMoves([{ itemId: 999, newStatus: 'pending' }], s)
    collectKeys(bad.invalid.map((i) => i.reason), keys)
    for (const k of ['error.in_past', 'error.homework_fixed', 'error.category_not_allowed', 'error.day_full', 'error.after_exam_deadline', 'error.exam_missing', 'error.not_allowed', 'banner.allDoneToday']) keys.add(k)

    expect(keys.size).toBeGreaterThan(15)
    for (const k of keys) {
      expect(hasKey('en', k), `en: ${k}`).toBe(true)
      expect(hasKey('nl', k), `nl: ${k}`).toBe(true)
    }
    expect(keyOf({ key: 'x' })).toBe('x')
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
