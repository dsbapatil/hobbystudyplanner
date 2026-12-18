import type {
  IsoDate,
  ReshuffleOption,
  ScheduleSnapshot,
  StudyItem,
  SurfaceEvent,
  SurfaceMode,
  SurfacePatch,
  SurfaceScope,
  SurfaceState,
  SyllabusDraft,
  UiText,
  WidgetId
} from '../types/planner'
import { addDays } from './dates'
import { checkPlacement, effectiveDayType, examById, isDayComplete, isRestDay, visibleItemsOn } from './rules'
import { buildReshuffleOptions, reshuffleTargets, validateMoves } from './reshuffle'
import { computeStreak } from './streak'

// The Surface Resolver (spec §3.3). One pure function handles every trigger:
// app events, human actions and agent responses. Same inputs always give the same patch.
//
// Priority: a decision the student is working on (reshuffle or exam draft) is never replaced
// by a background app event; app events only update its banner or data. Student-initiated
// triggers (human actions, agent replies to the student's own message) may replace it.

const LAYOUT: Record<SurfaceMode, { primary: WidgetId[]; secondary: WidgetId[] }> = {
  normal_day: { primary: ['today_checklist'], secondary: ['calendar_grid'] },
  focus: { primary: ['today_checklist'], secondary: [] },
  next_step: { primary: ['next_step_card'], secondary: [] },
  rest_day: { primary: ['today_checklist'], secondary: ['calendar_grid'] },
  vacation_mode: { primary: ['today_checklist'], secondary: ['calendar_grid'] },
  day_complete: { primary: ['today_checklist'], secondary: ['calendar_grid'] },
  behind_schedule: { primary: ['reshuffle_picker', 'today_checklist'], secondary: ['calendar_grid'] },
  exam_planning: { primary: ['syllabus_draft'], secondary: [] }
}

/** Postures the agent or student can explicitly request. */
export const AGENT_POSTURES: SurfaceMode[] = ['normal_day', 'focus', 'next_step']

export interface PostureValidation {
  ok: boolean
  posture?: SurfaceMode
  scope?: SurfaceScope
  dropped: string[]
}

/** Validates a requested posture and scope against the current snapshot. Drops invalid scope parts honestly. */
export function validatePosture(posture: SurfaceMode, scope: SurfaceScope | undefined, snapshot: ScheduleSnapshot): PostureValidation {
  const dropped: string[] = []
  if (!AGENT_POSTURES.includes(posture)) {
    return { ok: false, dropped: [`posture:${posture}`] }
  }

  const nextScope: SurfaceScope = {}
  if (scope?.examId != null) {
    const exam = examById(scope.examId, snapshot.exams)
    if (exam && exam.examDate >= snapshot.today) {
      nextScope.examId = exam.id
    } else {
      dropped.push(`examId:${scope.examId}`)
    }
  }

  if (scope?.subject && scope.subject.trim()) {
    const needle = scope.subject.trim().toLowerCase()
    const match =
      snapshot.items.find((i) => i.subject.trim().toLowerCase() === needle)?.subject ??
      snapshot.exams.find((e) => e.subject.trim().toLowerCase() === needle)?.subject
    if (match) {
      nextScope.subject = match
    } else {
      dropped.push(`subject:${scope.subject.trim()}`)
    }
  }

  if (scope?.spotlightTaskId != null) {
    const task = snapshot.items.find((i) => i.id === scope.spotlightTaskId && i.status === 'pending')
    if (task) {
      nextScope.spotlightTaskId = task.id
    } else {
      dropped.push(`spotlightTaskId:${scope.spotlightTaskId}`)
    }
  }

  return {
    ok: true,
    posture,
    scope: cleanScope(nextScope),
    dropped
  }
}

/** Display-only scope filter shared by widgets and tests. */
export function filterItemsByScope(items: StudyItem[], scope?: SurfaceScope): StudyItem[] {
  if (!scope) return items
  let out = items
  if (scope.examId != null) {
    out = out.filter((i) => i.examId === scope.examId)
  } else if (scope.subject) {
    const target = scope.subject.trim().toLowerCase()
    out = out.filter((i) => i.subject.trim().toLowerCase() === target)
  }
  return out
}

/** True when a subject or exam filter chip should be shown. */
export function hasActiveScopeFilter(scope?: SurfaceScope): boolean {
  return Boolean(scope && (scope.examId != null || (scope.subject && scope.subject.trim().length > 0)))
}

function cleanScope(scope?: SurfaceScope): SurfaceScope | undefined {
  if (!scope) return undefined
  const next: SurfaceScope = {}
  if (scope.examId != null) next.examId = scope.examId
  if (scope.subject && scope.subject.trim()) next.subject = scope.subject.trim()
  if (scope.spotlightTaskId != null) next.spotlightTaskId = scope.spotlightTaskId
  return Object.keys(next).length > 0 ? next : undefined
}

function pendingOnDate(date: IsoDate, snapshot: ScheduleSnapshot, scope?: SurfaceScope): StudyItem[] {
  const visible = visibleItemsOn(date, snapshot).filter((i) => i.status === 'pending')
  const filtered = filterItemsByScope(visible, scope)
  return filtered.length > 0 ? filtered : visible
}

function nextStepPatch(
  snapshot: ScheduleSnapshot,
  focusDate: IsoDate,
  requestedTaskId?: number,
  currentScope?: SurfaceScope,
  banner?: UiText
): SurfacePatch {
  const onFocus = pendingOnDate(focusDate, snapshot, currentScope)
  const candidates = onFocus.length > 0 ? onFocus : reshuffleTargets(snapshot)
  const chosen = (requestedTaskId != null ? candidates.find((i) => i.id === requestedTaskId) : undefined) ?? candidates[0]
  if (!chosen) return { bannerMessage: { key: 'banner.nothingToFocus' } }
  const reason: UiText = banner ?? { key: 'banner.nextStep' }
  return {
    ...layout('next_step'),
    focusDate: chosen.scheduledDate < focusDate ? chosen.scheduledDate : focusDate,
    bannerMessage: reason,
    assistantPrompt: null,
    activePayload: undefined,
    scope: cleanScope({
      subject: currentScope?.subject,
      examId: currentScope?.examId,
      spotlightTaskId: chosen.id
    }),
    composed: { reason, source: 'human' }
  }
}

function focusPatch(focusDate: IsoDate, currentScope?: SurfaceScope, banner?: UiText): SurfacePatch {
  const reason: UiText = banner ?? { key: 'banner.focusMode' }
  return {
    ...layout('focus'),
    focusDate,
    bannerMessage: reason,
    assistantPrompt: null,
    activePayload: undefined,
    scope: cleanScope(currentScope ? { subject: currentScope.subject, examId: currentScope.examId } : undefined),
    composed: { reason, source: 'human' }
  }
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

/** The calm default for a date: rest day, day complete, vacation mode, or a normal day. */
function baseState(snapshot: ScheduleSnapshot, focusDate: IsoDate, banner?: UiText, preserveScope?: SurfaceScope): SurfacePatch {
  const scope = cleanScope(preserveScope ? { subject: preserveScope.subject, examId: preserveScope.examId } : undefined)
  const common = { focusDate, activePayload: undefined, assistantPrompt: null, scope, composed: undefined }

  if (isRestDay(focusDate, snapshot.overrides, snapshot.defaultSlots)) {
    const reason: UiText = banner ?? { key: 'banner.restDay' }
    return {
      ...layout('rest_day'),
      ...common,
      bannerMessage: reason,
      composed: { reason, source: 'rule' }
    }
  }

  if (focusDate === snapshot.today && isDayComplete(focusDate, snapshot.items)) {
    const streak = computeStreak(snapshot.items, snapshot.today, snapshot.overrides, snapshot.defaultSlots)
    return {
      ...layout('day_complete'),
      ...common,
      scope: undefined,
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
    return {
      ...behindState(snapshot, focusDate, targets.map((i) => i.id), snapshot.today, overdueBanner(snapshot, targets.length)),
      scope: undefined,
      composed: undefined
    }
  }
  return baseState(snapshot, focusDate, calmBanner)
}

/** While a reshuffle is open, refresh it as the student ticks or moves items. */
function refreshBehind(current: SurfaceState, snapshot: ScheduleSnapshot): SurfacePatch {
  // Options Levi prepared (replanning) are about upcoming items: keep them as long as they still apply.
  const offered = current.activePayload?.reshuffleOptions ?? []
  if (offered.length > 0 && offered.every((o) => o.strategy === 'custom')) {
    const still = offered.filter(
      (o) => validateMoves(o.moves, snapshot).invalid.length === 0 && o.moves.every((m) => snapshot.items.find((i) => i.id === m.itemId)?.status === 'pending')
    )
    return still.length > 0 ? { activePayload: { ...current.activePayload, reshuffleOptions: still } } : baseState(snapshot, current.focusDate)
  }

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
  const items = draft.items.map((item) => {
    if (!item.scheduledDate) return item
    const ok = checkPlacement({ category: 'exam_prep', examId: -1 }, item.scheduledDate, probe).ok
    return ok ? item : { ...item, scheduledDate: null }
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

    case 'item_progress':
      if (current.mode === 'exam_planning') return {}
      return { bannerMessage: { key: 'banner.madeProgress' } }

    case 'item_done':
    case 'item_moved':
    case 'item_added':
    case 'item_deleted':
    case 'day_completed':
      if (current.mode === 'exam_planning') return {}
      if (current.mode === 'behind_schedule') return refreshBehind(current, snapshot)
      if (current.mode === 'next_step') {
        if (event.type === 'day_completed' || (current.focusDate === snapshot.today && isDayComplete(current.focusDate, snapshot.items))) {
          return baseState(snapshot, current.focusDate)
        }
        const remaining = pendingOnDate(current.focusDate, snapshot, current.scope)
        if (remaining.length === 0) return baseState(snapshot, current.focusDate, { key: 'banner.allCaughtUp' }, current.scope)
        const keepId = current.scope?.spotlightTaskId
        const nextId = remaining.some((i) => i.id === keepId) ? keepId : remaining[0]!.id
        return nextStepPatch(snapshot, current.focusDate, nextId, current.scope, current.bannerMessage ?? undefined)
      }
      if (current.mode === 'focus') {
        if (event.type === 'day_completed' || (current.focusDate === snapshot.today && isDayComplete(current.focusDate, snapshot.items))) {
          return baseState(snapshot, current.focusDate)
        }
        return {}
      }
      return baseState(snapshot, current.focusDate, undefined, event.type === 'day_completed' ? undefined : current.scope)

    case 'reshuffle_applied':
      return evaluate(snapshot, current.focusDate, { key: 'banner.planUpdated' })

    case 'exam_saved':
      return evaluate(snapshot, current.focusDate, { key: 'banner.examSaved' })

    // ----- Human actions -----
    case 'date_selected':
      if (isDecisionOpen(current)) return { focusDate: event.date }
      if (current.mode === 'focus') return focusPatch(event.date, current.scope, current.bannerMessage ?? undefined)
      return baseState(snapshot, event.date, undefined, current.scope)

    case 'day_type_toggled':
      if (current.mode === 'exam_planning') return { focusDate: event.date }
      return evaluate(snapshot, event.date)

    case 'day_capacity_changed':
      if (current.mode === 'exam_planning') return { focusDate: event.date }
      if (event.maxSlots === 0) return baseState(snapshot, event.date)
      return baseState(
        snapshot,
        event.date,
        event.maxSlots === 1 ? { key: 'banner.lightDay' } : { key: 'banner.normalDay' },
        current.scope
      )

    case 'add_exam_clicked':
      return {
        ...layout('exam_planning'),
        focusDate: current.focusDate,
        bannerMessage: { key: 'banner.newExam' },
        assistantPrompt: { key: 'assistant.pasteTopics' },
        activePayload: undefined,
        scope: undefined,
        composed: undefined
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

    case 'scope_changed': {
      const next = cleanScope(event.scope)
      if (current.mode === 'next_step') {
        const candidates = pendingOnDate(current.focusDate, snapshot, next)
        if (candidates.length > 0) return nextStepPatch(snapshot, current.focusDate, next?.spotlightTaskId ?? candidates[0]!.id, next)
        return baseState(snapshot, current.focusDate, undefined, next)
      }
      return { scope: next }
    }

    case 'scope_cleared':
      if (current.mode === 'next_step') return baseState(snapshot, current.focusDate)
      return { scope: undefined }

    case 'focus_clicked':
      return focusPatch(current.focusDate, current.scope)

    case 'next_step_clicked':
      return nextStepPatch(snapshot, current.focusDate, event.taskId, current.scope)

    case 'next_step_switched':
      return nextStepPatch(snapshot, current.focusDate, event.taskId, current.scope)

    case 'layout_reset':
      return baseState(snapshot, current.focusDate)

    case 'draft_dismissed':
    case 'reshuffle_dismissed':
      return baseState(snapshot, current.focusDate, undefined, current.scope)

    // ----- Agent responses -----
    case 'agent_intent':
      return resolveAgentIntent(event, current, snapshot)
  }
}

/** Convenience for callers: apply the patch to get the next full state. */
export function applySurfacePatch(state: SurfaceState, patch: SurfacePatch): SurfaceState {
  return { ...state, ...patch }
}
