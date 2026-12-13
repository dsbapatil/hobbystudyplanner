import type {
  IsoDate,
  ReshuffleOption,
  ScheduleSnapshot,
  SurfaceEvent,
  SurfaceMode,
  SurfacePatch,
  SurfaceState,
  SyllabusDraft,
  UiText,
  WidgetId
} from '../types/planner'
import { addDays } from './dates'
import { checkPlacement, effectiveDayType, examById, isDayComplete } from './rules'
import { buildReshuffleOptions, reshuffleTargets, validateMoves } from './reshuffle'
import { computeStreak } from './streak'

// The Surface Resolver (spec §3.3). One pure function handles every trigger:
// app events, human actions and agent responses. Same inputs always give the same patch.
//
// Priority: a decision the student is working on (reshuffle or exam draft) is never replaced
// by a background app event; app events only update its banner or data. Student-initiated
// triggers (human actions, agent replies to the student's own message) may replace it.

const LAYOUT: Record<SurfaceMode, { primary: WidgetId[]; secondary: WidgetId[] }> = {
  normal_day: { primary: ['capacity_bar', 'today_checklist'], secondary: ['calendar_grid'] },
  vacation_mode: { primary: ['capacity_bar', 'today_checklist'], secondary: ['calendar_grid'] },
  day_complete: { primary: ['capacity_bar', 'today_checklist'], secondary: ['calendar_grid'] },
  behind_schedule: { primary: ['reshuffle_picker', 'today_checklist'], secondary: ['calendar_grid'] },
  exam_planning: { primary: ['syllabus_draft'], secondary: ['calendar_grid'] }
}

/** Modes the agent is allowed to request. The others are decided by the rules only. */
const AGENT_MODES: SurfaceMode[] = ['normal_day', 'behind_schedule', 'exam_planning']

function layout(mode: SurfaceMode) {
  return { mode, primaryWidgets: [...LAYOUT[mode].primary], secondaryWidgets: [...LAYOUT[mode].secondary] }
}

function isDecisionOpen(state: SurfaceState): boolean {
  return state.mode === 'behind_schedule' || state.mode === 'exam_planning'
}

export function initialSurface(today: IsoDate): SurfaceState {
  return { ...layout('normal_day'), focusDate: today, bannerMessage: null, assistantPrompt: null }
}

/** The calm default for a date: day complete, vacation mode, or a normal day. */
function baseState(snapshot: ScheduleSnapshot, focusDate: IsoDate, banner?: UiText): SurfacePatch {
  const common = { focusDate, activePayload: undefined, assistantPrompt: null }

  if (focusDate === snapshot.today && isDayComplete(focusDate, snapshot.items)) {
    const streak = computeStreak(snapshot.items, snapshot.today)
    return {
      ...layout('day_complete'),
      ...common,
      bannerMessage: banner ?? { key: 'banner.dayComplete', params: { streak } },
      assistantPrompt: { key: 'assistant.dayComplete' }
    }
  }

  const dayType = effectiveDayType(focusDate, snapshot.overrides)
  if (dayType === 'vacation') {
    return {
      ...layout('vacation_mode'),
      ...common,
      bannerMessage: banner ?? { key: 'banner.vacationMode' }
    }
  }

  return { ...layout('normal_day'), ...common, bannerMessage: banner ?? null }
}

function behindState(
  snapshot: ScheduleSnapshot,
  focusDate: IsoDate,
  targetItemIds: number[],
  from: IsoDate,
  banner: UiText,
  options?: ReshuffleOption[]
): SurfacePatch {
  return {
    ...layout('behind_schedule'),
    focusDate,
    bannerMessage: banner,
    assistantPrompt: { key: 'assistant.pickPlan' },
    activePayload: {
      targetItemIds,
      reshuffleOptions: options ?? buildReshuffleOptions(snapshot, { itemIds: targetItemIds, from })
    }
  }
}

function overdueBanner(snapshot: ScheduleSnapshot, count: number): UiText {
  const nextExam = [...snapshot.exams].filter((e) => e.examDate > snapshot.today).sort((a, b) => a.examDate.localeCompare(b.examDate))[0]
  if (!nextExam) return { key: 'banner.behind', params: { count } }
  // Mention the next exam to show why catching up matters. Dates stay ISO; the UI formats them.
  return { key: 'banner.behindExam', params: { count, examSubject: nextExam.subject, examDate: nextExam.examDate } }
}

/** Fresh check: behind schedule if anything is overdue, otherwise the calm default. */
function evaluate(snapshot: ScheduleSnapshot, focusDate: IsoDate, calmBanner?: UiText): SurfacePatch {
  const targets = reshuffleTargets(snapshot)
  if (targets.length > 0) {
    return behindState(snapshot, focusDate, targets.map((i) => i.id), snapshot.today, overdueBanner(snapshot, targets.length))
  }
  return baseState(snapshot, focusDate, calmBanner)
}

/** While a reshuffle is open, refresh it as the student ticks or moves items. */
function refreshBehind(current: SurfaceState, snapshot: ScheduleSnapshot): SurfacePatch {
  const ids = current.activePayload?.targetItemIds ?? []
  const remaining = snapshot.items.filter((i) => {
    if (!ids.includes(i.id) || i.status !== 'pending') return false
    if (i.scheduledDate <= snapshot.today) return true
    const exam = examById(i.examId, snapshot.exams)
    return !!exam && i.scheduledDate >= exam.examDate
  })
  if (remaining.length === 0) return baseState(snapshot, current.focusDate, { key: 'banner.allCaughtUp' })
  const from = remaining.some((i) => i.scheduledDate !== snapshot.today) ? snapshot.today : addDays(snapshot.today, 1)
  return behindState(
    snapshot,
    current.focusDate,
    remaining.map((i) => i.id),
    from,
    current.bannerMessage ?? overdueBanner(snapshot, remaining.length)
  )
}

/** Keeps only draft dates that still obey the rules; anything else becomes "needs a date". */
export function sanitizeDraft(draft: SyllabusDraft, snapshot: ScheduleSnapshot): SyllabusDraft {
  const probe: ScheduleSnapshot = {
    ...snapshot,
    exams: [...snapshot.exams, { id: -1, subject: draft.subject, title: draft.title, examDate: draft.examDate, color: '' }]
  }
  const reserved = new Map<IsoDate, number>()
  const items = draft.items.map((item) => {
    if (!item.scheduledDate) return item
    const ok = checkPlacement({ category: 'exam_prep', examId: -1 }, item.scheduledDate, probe, reserved).ok
    if (!ok) return { ...item, scheduledDate: null }
    reserved.set(item.scheduledDate, (reserved.get(item.scheduledDate) ?? 0) + 1)
    return item
  })
  return { ...draft, items }
}

function resolveAgentIntent(
  event: Extract<SurfaceEvent, { type: 'agent_intent' }>,
  current: SurfaceState,
  snapshot: ScheduleSnapshot
): SurfacePatch {
  const reply = { assistantPrompt: { text: event.replyText } }
  const focusDate = event.focusDate ?? current.focusDate
  const mode = event.targetMode

  if (event.openExamWizard && !event.payload?.syllabusDraft) {
    return {
      ...layout('exam_planning'),
      focusDate,
      bannerMessage: { key: 'banner.newExam' },
      activePayload: undefined,
      ...reply
    }
  }

  if (!mode || !AGENT_MODES.includes(mode)) {
    if (event.focusDate && event.focusDate !== current.focusDate) {
      if (isDecisionOpen(current)) return { focusDate, ...reply }
      return { ...baseState(snapshot, focusDate), ...reply }
    }
    return reply
  }

  if (mode === 'exam_planning') {
    const draft = event.payload?.syllabusDraft
    if (!draft) return reply
    return {
      ...layout('exam_planning'),
      focusDate,
      bannerMessage: { key: 'banner.agentDraft', params: { subject: draft.subject } },
      activePayload: { syllabusDraft: sanitizeDraft(draft, snapshot) },
      ...reply
    }
  }

  if (mode === 'behind_schedule') {
    const proposed = event.payload?.reshuffleOptions ?? []
    // An option is shown only if every one of its moves passes the rules.
    const valid = proposed.filter((o) => validateMoves(o.moves, snapshot).invalid.length === 0).slice(0, 3)
    const targetIds =
      event.payload?.targetItemIds ?? (valid.length > 0 ? [...new Set(valid.flatMap((o) => o.moves.map((m) => m.itemId)))] : reshuffleTargets(snapshot).map((i) => i.id))
    if (targetIds.length === 0) return reply
    const patch = behindState(snapshot, focusDate, targetIds, snapshot.today, { key: 'banner.agentReshuffle' }, valid.length > 0 ? valid : undefined)
    return { ...patch, ...reply }
  }

  return { ...baseState(snapshot, focusDate), ...reply }
}

export function resolveSurface(event: SurfaceEvent, current: SurfaceState, snapshot: ScheduleSnapshot): SurfacePatch {
  switch (event.type) {
    // ----- App events -----
    case 'app_opened':
      return evaluate(snapshot, snapshot.today)

    case 'item_done':
    case 'item_moved':
    case 'item_added':
    case 'item_deleted':
    case 'day_completed':
      if (current.mode === 'exam_planning') return {}
      if (current.mode === 'behind_schedule') return refreshBehind(current, snapshot)
      return baseState(snapshot, current.focusDate)

    case 'day_full':
      return {
        bannerMessage: { key: 'banner.dayFull', params: { date: event.date } }
      }

    case 'reshuffle_applied':
      return evaluate(snapshot, current.focusDate, { key: 'banner.planUpdated' })

    case 'exam_saved':
      return evaluate(snapshot, current.focusDate, { key: 'banner.examSaved' })

    // ----- Human actions -----
    case 'date_selected':
      if (isDecisionOpen(current)) return { focusDate: event.date }
      return baseState(snapshot, event.date)

    case 'day_type_toggled':
      if (current.mode === 'exam_planning') return { focusDate: event.date }
      return evaluate(snapshot, event.date)

    case 'add_exam_clicked':
      return {
        ...layout('exam_planning'),
        focusDate: current.focusDate,
        bannerMessage: { key: 'banner.newExam' },
        assistantPrompt: { key: 'assistant.pasteTopics' },
        activePayload: undefined
      }

    case 'didnt_finish_clicked': {
      // Only exam prep is moved; homework stays on its day and prep is optional.
      const leftovers = snapshot.items.filter(
        (i) => i.scheduledDate === snapshot.today && i.status === 'pending' && i.category === 'exam_prep'
      )
      if (leftovers.length === 0) return { bannerMessage: { key: 'banner.nothingToMove' } }
      return behindState(
        snapshot,
        current.focusDate,
        leftovers.map((i) => i.id),
        addDays(snapshot.today, 1),
        { key: 'banner.didntFinish' }
      )
    }

    case 'draft_dismissed':
    case 'reshuffle_dismissed':
      return baseState(snapshot, current.focusDate)

    // ----- Agent responses -----
    case 'agent_intent':
      return resolveAgentIntent(event, current, snapshot)
  }
}

/** Convenience for callers: apply the patch to get the next full state. */
export function applySurfacePatch(state: SurfaceState, patch: SurfacePatch): SurfaceState {
  return { ...state, ...patch }
}
