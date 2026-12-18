import type {
  DayType,
  IsoDate,
  ItemCategory,
  ItemStatus,
  ProposedChange,
  ReshuffleOption,
  ScheduleSnapshot,
  StudentProfile,
  StudyItem,
  SurfaceEvent,
  SurfaceState
} from '#shared/types/planner'
import { summarizeChange } from '#shared/utils/change-summary'
import { dateRange } from '#shared/utils/dates'
import type { AgendaOption, AgendaWarning } from '#shared/utils/engine'
import { checkExamPlanRules, checkReshuffleRules, pickSilentOption, type BatchCheck } from '#shared/utils/hand-edit'
import { maxSlotsFor } from '#shared/utils/rules'
import { applySurfacePatch, resolveSurface } from '#shared/utils/surface'
import { clampItemMinutes } from '#shared/utils/workload'
import { ApiError, useApi, type CopilotReply, type InitData } from './useApi'

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'
export type BookScope = 'day' | 'exam' | 'subject'

/** The card shown for a change the student made by hand, when there is something to decide. */
export interface HandCard {
  id: number
  options: AgendaOption[]
  error: string
}

type HandChoice = { option: AgendaOption; override: boolean } | null
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never
type ChangeBody = DistributiveOmit<ProposedChange, 'summary'>

/** Resolves the card on screen. Module level: only used in the browser, and a function cannot live in useState. */
let resolveHandCard: ((choice: HandChoice) => void) | null = null

/**
 * The single place that holds the schedule and the surface, and the only place that changes the layout.
 * Pattern for every mutation: call the API -> reload the snapshot -> dispatch the matching event
 * to the shared resolver -> apply its patch. Components never set `mode` or widgets themselves.
 */
export function usePlanner() {
  const api = useApi()
  const resetAll = usePlannerReset()
  const router = useRouter()
  const { t, setLocale } = useI18n()
  const { errorText } = useUiText()

  const snapshot = useState<ScheduleSnapshot | null>('planner.snapshot', () => null)
  const surface = useState<SurfaceState | null>('planner.surface', () => null)
  const streak = useState<number>('planner.streak', () => 0)
  const profile = useState<StudentProfile | null>('planner.profile', () => null)
  const today = useState<string>('planner.today', () => '')
  const status = useState<LoadStatus>('planner.status', () => 'idle')
  const loadError = useState<string>('planner.error', () => '')
  const toast = useState<{ id: number; text: string } | null>('planner.toast', () => null)
  const assistantOpen = useState<boolean>('planner.assistantOpen', () => false)
  const checkinDismissedDate = useState<string>('planner.checkinDismissed', () => '')
  const chatLog = useState<{ role: 'user' | 'assistant'; text: string }[]>('planner.chatLog', () => [])
  /** Server-side id of the chat on screen; null until Levi has answered once. */
  const chatSessionId = useState<string | null>('planner.chatSessionId', () => null)
  /** Latest proactive check-in reply; CornerAssistant adopts its proposals (if any) and clears it. */
  const checkinReply = useState<CopilotReply | null>('planner.checkinReply', () => null)
  const checkinInFlight = useState<boolean>('planner.checkinInFlight', () => false)
  /** Bumped by resetChat(); in-flight replies compare it and drop themselves when stale. */
  const chatEpoch = useState<number>('planner.chatEpoch', () => 0)
  const activeTaskId = useState<number | null>('planner.activeTaskId', () => null)
  const activeBookScope = useState<BookScope>('planner.activeBookScope', () => 'subject')
  const madeProgressIds = useState<number[]>('planner.madeProgressIds', () => [])
  const progressLoaded = useState<boolean>('planner.progressLoaded', () => false)
  const handCard = useState<HandCard | null>('planner.handCard', () => null)
  /** A hand-made change is being checked, decided on or saved. New ones are refused, so a double tap cannot add twice. */
  const handBusy = useState<boolean>('planner.handBusy', () => false)

  if (import.meta.client && !checkinDismissedDate.value) {
    try {
      const stored = window.localStorage.getItem('val.checkinDismissedDate')
      if (stored) checkinDismissedDate.value = stored
    } catch {
      // ignore storage errors
    }
  }

  if (import.meta.client && !progressLoaded.value) {
    progressLoaded.value = true
    try {
      const raw = window.localStorage.getItem('val.madeProgressIds')
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) madeProgressIds.value = parsed.filter((n): n is number => typeof n === 'number')
      }
    } catch {
      // ignore storage errors
    }
  }

  function saveMadeProgress(ids: number[]) {
    madeProgressIds.value = ids
    if (import.meta.client) {
      try {
        window.localStorage.setItem('val.madeProgressIds', JSON.stringify(ids))
      } catch {
        // ignore storage errors
      }
    }
  }

  function hasMadeProgress(itemId: number): boolean {
    return madeProgressIds.value.includes(itemId)
  }

  function clearMadeProgress(itemId: number) {
    if (madeProgressIds.value.includes(itemId)) {
      saveMadeProgress(madeProgressIds.value.filter((id) => id !== itemId))
    }
  }

  function markMadeProgress(item: StudyItem) {
    if (!madeProgressIds.value.includes(item.id)) {
      saveMadeProgress([...madeProgressIds.value, item.id])
    }
    dispatch({ source: 'app', type: 'item_progress', itemId: item.id })
  }

  function dismissCheckin(date: IsoDate) {
    checkinDismissedDate.value = date
    if (import.meta.client) {
      try {
        window.localStorage.setItem('val.checkinDismissedDate', date)
      } catch {
        // ignore storage errors
      }
    }
  }

  const CHECKIN_KEY = 'val.lastCheckin'
  const SESSION_KEY = 'val.chatSession'

  function setChatSession(id: string | null) {
    chatSessionId.value = id
    if (!import.meta.client) return
    try {
      if (id) window.localStorage.setItem(SESSION_KEY, JSON.stringify({ id, day: today.value }))
      else window.localStorage.removeItem(SESSION_KEY)
    } catch {
      // ignore storage errors
    }
  }

  /** After a reload, show today's chat again. Older chats stay available under "Past chats". */
  async function restoreChat() {
    if (!import.meta.client || chatSessionId.value || chatLog.value.length) return
    let saved: { id?: string; day?: string } = {}
    try {
      saved = JSON.parse(window.localStorage.getItem(SESSION_KEY) ?? '{}') ?? {}
    } catch {
      return
    }
    if (!saved.id || saved.day !== today.value) return
    const epoch = chatEpoch.value
    try {
      const { messages } = await api.getChat(saved.id)
      if (epoch !== chatEpoch.value || chatLog.value.length) return
      chatLog.value = messages
      chatSessionId.value = saved.id
    } catch {
      // deleted or unreachable: start with an empty chat
    }
  }

  /** Switches the chat window to a past chat. */
  async function openChat(id: string) {
    const { messages } = await api.getChat(id)
    resetChat()
    chatLog.value = messages
    setChatSession(id)
  }

  /**
   * Proactive Levi message, at most once per calendar day (client `today`). Silent on failure and
   * does not mark the day as done then. Skips when the student already chatted.
   */
  async function requestCheckin(): Promise<boolean> {
    if (!import.meta.client || checkinInFlight.value) return false
    if (status.value !== 'ready' || !snapshot.value || !today.value) return false
    if (chatLog.value.some((m) => m.role === 'user')) return false
    const day = today.value
    try {
      if (window.localStorage.getItem(CHECKIN_KEY) === day) return false
    } catch {
      // storage unavailable: fall through (in-flight guard still prevents duplicates)
    }
    checkinInFlight.value = true
    const epoch = chatEpoch.value
    try {
      const reply = await api.copilotCheckin()
      if (!reply.replyText?.trim()) return false
      if (epoch !== chatEpoch.value) return false
      // The student may have started chatting while we waited: don't interleave.
      if (chatLog.value.some((m) => m.role === 'user')) return false
      chatLog.value.push({ role: 'assistant', text: reply.replyText })
      if (reply.sessionId) setChatSession(reply.sessionId)
      checkinReply.value = reply
      try {
        window.localStorage.setItem(CHECKIN_KEY, day)
      } catch {
        // ignore storage errors
      }
      // Surface patch only; never navigate the student unprompted.
      dispatch({
        source: 'agent',
        type: 'agent_intent',
        replyText: reply.replyText,
        targetMode: reply.targetMode,
        payload: reply.payload
      })
      return true
    } catch {
      return false
    } finally {
      checkinInFlight.value = false
    }
  }

  /**
   * Start a fresh chat: clears the log and bumps the epoch so CornerAssistant drops its pending
   * proposals/draft/loading state and late Gemini replies are ignored. Never touches the plan,
   * `val.lastCheckin`, or triggers a new check-in.
   */
  function resetChat() {
    chatEpoch.value++
    chatLog.value = []
    checkinReply.value = null
    setChatSession(null)
  }

  function openTaskBook(id: number, scope?: BookScope) {
    activeTaskId.value = id
    if (scope) activeBookScope.value = scope
  }

  function closeTaskBook() {
    activeTaskId.value = null
  }

  function notify(text: string) {
    const id = Date.now()
    toast.value = { id, text }
    setTimeout(() => {
      if (toast.value?.id === id) toast.value = null
    }, 4500)
  }

  /** The only way the layout changes: event -> resolver -> patch. */
  function dispatch(event: SurfaceEvent) {
    if (!snapshot.value || !surface.value) return
    surface.value = applySurfacePatch(surface.value, resolveSurface(event, surface.value, snapshot.value))
  }

  /** Applies an agent reply: updates surface state, refreshes default slots if remembered, opens a task notebook, or navigates to the requested screen. */
  async function applyAgentReply(reply: CopilotReply) {
    if (!snapshot.value || !surface.value) await init()
    if (reply.defaultSlotsUpdated) await reload()
    if (reply.remembered?.length) {
      notify(t('ui.assistant.remembered', { count: reply.remembered.length }))
    }
    const ui = reply.uiAction
    dispatch({
      source: 'agent',
      type: 'agent_intent',
      replyText: reply.replyText,
      targetMode: reply.targetMode,
      payload: reply.payload,
      focusDate: ui?.focusDate,
      openExamWizard: ui?.openExamWizard
    })

    if (ui?.openTaskId != null && snapshot.value?.items.some((i) => i.id === ui.openTaskId)) {
      openTaskBook(ui.openTaskId, 'subject')
      return
    }

    const route = router.currentRoute.value
    if (ui?.view === 'exams') {
      if (route.path !== '/exams') await router.push('/exams')
    } else if (ui?.view === 'notes') {
      await router.push({ path: '/notes', query: ui.subject ? { subject: ui.subject } : undefined })
    } else if (ui?.view === 'calendar' || reply.targetMode || ui?.focusDate || ui?.openExamWizard || ui?.examId != null) {
      if (ui?.subject || ui?.examId != null) {
        dispatch({
          source: 'human',
          type: 'scope_changed',
          scope: {
            ...(ui.subject ? { subject: ui.subject } : {}),
            ...(ui.examId != null ? { examId: ui.examId } : {})
          }
        })
      }
      if (route.path !== '/') await router.push('/')
    }
  }

  function applyData(d: InitData, withSurface: boolean) {
    snapshot.value = d.snapshot
    streak.value = d.streak
    profile.value = d.profile
    today.value = d.snapshot.today
    if (withSurface) surface.value = d.surface
  }

  async function switchLocale(code: 'en' | 'nl') {
    await setLocale(code)
  }

  async function init() {
    status.value = 'loading'
    const epoch = chatEpoch.value
    try {
      const d = await api.init()
      if (epoch !== chatEpoch.value) return // state was reset (logout / profile switch) while loading
      applyData(d, true)
      status.value = 'ready'
      if (profile.value) await switchLocale(profile.value.locale)
      else await router.replace('/profile')
    } catch (e) {
      if (e instanceof ApiError && e.code === 'pin_required') return
      loadError.value = e instanceof ApiError ? e.code : 'network'
      status.value = 'error'
    }
  }

  /** Ends the session on the server (best effort), wipes all client state and returns to the profile picker. */
  async function logout() {
    try {
      await api.logout()
    } catch {
      // cookie may already be gone; still leave
    }
    resetAll()
    await router.push('/pin')
  }

  /** Re-reads the schedule, keeping the current surface. */
  async function reload() {
    const d = await api.init()
    applyData(d, false)
  }

  /** Runs a mutation; on failure shows a translated toast. Returns null on failure. */
  async function run<T>(fn: () => Promise<T>, date?: IsoDate): Promise<T | null> {
    try {
      return await fn()
    } catch (e) {
      const code = e instanceof ApiError ? e.code : 'network'
      if (code === 'pin_required') return null
      const max = date && snapshot.value ? maxSlotsFor(date, snapshot.value.overrides, snapshot.value.defaultSlots) : 3
      notify(errorText(code, { max, subject: '' }))
      return null
    }
  }

  // ----- Changes made by hand: same engine and same card as Levi's proposals -----

  function change(body: ChangeBody): ProposedChange {
    const summary = snapshot.value ? summarizeChange(body, snapshot.value, profile.value?.locale ?? 'en').slice(0, 300) : ''
    return { ...body, summary } as ProposedChange
  }

  function ask(options: AgendaOption[], error = ''): Promise<HandChoice> {
    resolveHandCard?.(null)
    return new Promise((resolve) => {
      resolveHandCard = resolve
      handCard.value = { id: Date.now(), options, error }
    })
  }

  /** Called by the card: the picked option, or null for Cancel. */
  function answerHandCard(choice: HandChoice) {
    const resolve = resolveHandCard
    resolveHandCard = null
    handCard.value = null
    resolve?.(choice)
  }

  async function exclusive<T>(refused: T, fn: () => Promise<T>): Promise<T> {
    if (handBusy.value) return refused
    handBusy.value = true
    try {
      return await fn()
    } finally {
      handBusy.value = false
    }
  }

  async function refresh() {
    try {
      await reload()
    } catch {
      // saved already; refreshing is best effort
    }
  }

  /**
   * Saves changes through /api/agenda/propose -> /api/agenda/schedule. Saved straight away when there is nothing to
   * decide; otherwise the student picks on the card. False = nothing was saved (cancelled, refused or failed).
   */
  function saveChanges(changes: ProposedChange[], date?: IsoDate): Promise<boolean> {
    return exclusive(false, async () => {
      let error = ''
      for (;;) {
        const res = await run(() => api.agendaPropose(changes), date)
        if (!res) return false
        if (res.assessment.status === 'invalid' || !res.options.length) {
          notify(errorText(res.assessment.error ?? 'generic', { subject: '' }))
          return false
        }
        // After `agenda_changed` the student always gets to look again.
        const silent = error ? null : pickSilentOption(changes, res)
        const choice: HandChoice = silent ? { option: silent, override: false } : await ask(res.options, error)
        if (!choice) return false
        const { option, override } = choice
        try {
          await api.agendaSchedule({
            changes: option.changes,
            fingerprint: res.fingerprint,
            ...(override ? { override: true, overrideIndexes: option.overrideIndexes } : {})
          })
          break
        } catch (e) {
          const code = e instanceof ApiError ? e.code : 'network'
          if (code === 'agenda_changed') {
            await refresh()
            error = errorText(code)
            continue
          }
          if (code !== 'pin_required') notify(errorText(code, { subject: '' }))
          return false
        }
      }
      await refresh()
      return true
    })
  }

  /** Only the rows the warning is about; all of them when only the server saw a problem. */
  function flagged<R>(rows: readonly R[], check: BatchCheck, id: (row: R) => number): readonly R[] {
    return check.itemIds.length ? rows.filter((r) => check.itemIds.includes(id(r))) : rows
  }

  /**
   * For the two writes with their own route (catch-up, new exam plan): asks first when they break one of the
   * student's `never` rules. The server checks again and refuses without `override`.
   */
  function saveWithRules<T>(check: (s: ScheduleSnapshot) => BatchCheck, lines: (s: ScheduleSnapshot) => ProposedChange[], write: (override: boolean) => Promise<T>): Promise<T | null> {
    return exclusive<T | null>(null, async () => {
      let serverWarnings: AgendaWarning[] = []
      for (;;) {
        const s = snapshot.value
        if (!s) return null
        let warnings = check(s).warnings
        if (!warnings.length) warnings = serverWarnings
        let override = false
        if (warnings.length) {
          const choice = await ask([{ id: 'a', recommended: false, changes: lines(s), warnings, needsOverride: true, overrideIndexes: [] }])
          if (!choice) return null
          override = true
        }
        try {
          return await write(override)
        } catch (e) {
          const code = e instanceof ApiError ? e.code : 'network'
          if (code === 'needs_override' && !override) {
            await refresh()
            serverWarnings = [{ code: 'student_rule', text: { key: 'error.student_rule' } }]
            continue
          }
          if (code !== 'pin_required') notify(errorText(code, { subject: '' }))
          return null
        }
      }
    })
  }

  // ----- Mutations -----

  /** Tick / untick. Returns what happened so the widget can celebrate. */
  async function toggleDone(item: StudyItem): Promise<'done' | 'undone' | 'day_completed' | null> {
    const res = await run(() => api.patchItem(item.id, { status: item.status === 'done' ? 'pending' : 'done' }), item.scheduledDate)
    if (!res) return null
    if (res.item.status === 'done') clearMadeProgress(item.id)
    await reload()
    if (res.dayCompleted) {
      dispatch({ source: 'app', type: 'day_completed', date: res.item.scheduledDate })
      return 'day_completed'
    }
    dispatch({ source: 'app', type: 'item_done', itemId: item.id })
    return res.item.status === 'done' ? 'done' : 'undone'
  }

  async function parkItem(item: StudyItem): Promise<boolean> {
    const res = await run(() => api.patchItem(item.id, { status: 'spillover' }))
    if (!res) return false
    await reload()
    dispatch({ source: 'app', type: 'item_moved', itemId: item.id })
    return true
  }

  /** Moves an item to a date (calendar drag, or rescheduling a parked item). */
  async function moveItem(item: StudyItem, date: IsoDate): Promise<boolean> {
    if (item.status === 'pending' && date === item.scheduledDate) return true
    const patch = { scheduledDate: date, ...(item.status !== 'pending' ? { status: 'pending' as const } : {}) }
    if (!(await saveChanges([change({ op: 'update_item', itemId: item.id, patch })], date))) return false
    dispatch({ source: 'app', type: 'item_moved', itemId: item.id })
    return true
  }

  type NewItem = { scheduledDate: IsoDate; subject: string; category: ItemCategory; topicOrSection: string; examId?: number | null; notes?: string; estMinutes?: number }

  /** All new items are one request: they are saved together or not at all. */
  async function addItemsBatch(entries: NewItem[]): Promise<number> {
    if (!entries.length) return 0
    const before = new Set(snapshot.value?.items.map((i) => i.id))
    const changes = entries.map((b) =>
      change({
        op: 'add_item',
        item: {
          date: b.scheduledDate,
          subject: b.subject,
          category: b.category,
          topicOrSection: b.topicOrSection,
          examId: b.examId ?? null,
          ...(b.notes ? { notes: b.notes } : {}),
          ...(b.estMinutes != null ? { estMinutes: clampItemMinutes(b.estMinutes) } : {})
        }
      })
    )
    if (!(await saveChanges(changes, entries[0]!.scheduledDate))) return 0
    const added = (snapshot.value?.items ?? []).filter((i) => !before.has(i.id)).map((i) => i.id)
    dispatch({ source: 'app', type: 'item_added', itemId: added.length ? Math.max(...added) : 0 })
    return entries.length
  }

  async function addItem(b: NewItem): Promise<boolean> {
    return (await addItemsBatch([b])) > 0
  }

  async function updateItem(
    item: StudyItem,
    patch: {
      topicOrSection?: string
      scheduledDate?: IsoDate
      subject?: string
      category?: ItemCategory
      examId?: number | null
    }
  ): Promise<boolean> {
    if (!(await saveChanges([change({ op: 'update_item', itemId: item.id, patch })], patch.scheduledDate ?? item.scheduledDate))) return false
    if (patch.scheduledDate && patch.scheduledDate !== item.scheduledDate) dispatch({ source: 'app', type: 'item_moved', itemId: item.id })
    return true
  }

  async function updateItemNotes(item: StudyItem, notes: string): Promise<boolean> {
    const res = await run(() => api.patchItem(item.id, { notes }))
    if (!res) return false
    await reload()
    notify(t('ui.notes.saved'))
    return true
  }

  async function removeItem(item: StudyItem): Promise<boolean> {
    if (!(await saveChanges([change({ op: 'delete_item', itemId: item.id })]))) return false
    clearMadeProgress(item.id)
    dispatch({ source: 'app', type: 'item_deleted', itemId: item.id })
    return true
  }

  function setDay(startDate: IsoDate, endDate: IsoDate, patch: { dayType?: DayType; maxSlots?: number }): Promise<boolean> {
    return saveChanges([change({ op: 'set_day', startDate, endDate, ...patch })])
  }

  async function setDayType(date: IsoDate, dayType: DayType): Promise<boolean> {
    return setDayTypeRange(date, date, dayType)
  }

  async function setDayTypeRange(startDate: IsoDate, endDate: IsoDate, dayType: DayType): Promise<boolean> {
    if (!(await setDay(startDate, endDate, { dayType }))) return false
    dispatch({ source: 'human', type: 'day_type_toggled', date: startDate })
    notify(t('ui.vacation.saved', { count: dateRange(startDate, endDate).length }))
    return true
  }

  async function setDayCapacity(date: IsoDate, maxSlots: number): Promise<boolean> {
    return setDayCapacityRange(date, date, maxSlots)
  }

  async function setDayCapacityRange(startDate: IsoDate, endDate: IsoDate, maxSlots: number, dayType?: DayType): Promise<boolean> {
    if (!(await setDay(startDate, endDate, { maxSlots, ...(dayType !== undefined ? { dayType } : {}) }))) return false
    dispatch({ source: 'human', type: 'day_capacity_changed', date: startDate, maxSlots })
    return true
  }

  async function applyReshuffle(option: ReshuffleOption): Promise<boolean> {
    const res = await saveWithRules(
      (s) => checkReshuffleRules(option.moves, s),
      (s) => flagged(option.moves, checkReshuffleRules(option.moves, s), (m) => m.itemId).map((m) => change({ op: 'update_item', itemId: m.itemId, patch: m.newStatus === 'spillover' ? { status: 'spillover' } : m.newDate ? { scheduledDate: m.newDate } : { status: m.newStatus } })),
      (override) => api.applyReshuffle(option.moves, override)
    )
    if (!res) return false
    await refresh()
    dispatch({ source: 'app', type: 'reshuffle_applied' })
    return true
  }

  /** Saves a draft as an exam. Returns the topics that no longer fit (dropped by the server), or null on failure. */
  async function saveExam(draft: Parameters<typeof api.confirmExam>[0]): Promise<string[] | null> {
    const res = await saveWithRules(
      (s) => checkExamPlanRules(draft, s),
      (s) => {
        const check = checkExamPlanRules(draft, s)
        return [
          ...flagged(check.kept.map((k, n) => ({ ...k, id: -(n + 1) })), check, (k) => k.id).map((k) => change({ op: 'add_item', item: { date: k.scheduledDate, subject: draft.subject, category: 'exam_prep', topicOrSection: k.topicOrSection, examId: null } })),
          ...flagged(check.moves, check, (m) => m.id).map((m) => change({ op: 'update_item', itemId: m.id, patch: { scheduledDate: m.date } }))
        ]
      },
      (override) => api.confirmExam({ ...draft, ...(override ? { override: true } : {}) })
    )
    if (!res) return null
    await refresh()
    dispatch({ source: 'app', type: 'exam_saved' })
    if (res.droppedTopics.length > 0) notify(t('ui.draft.dropped', { count: res.droppedTopics.length }))
    return res.droppedTopics
  }

  async function updateExam(id: number, b: { title?: string; subject?: string; examDate?: IsoDate; color?: string }): Promise<boolean> {
    const patch = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined))
    if (!Object.keys(patch).length) return true
    if (!(await saveChanges([change({ op: 'update_exam', examId: id, patch })]))) return false
    dispatch({ source: 'app', type: 'reshuffle_applied' })
    return true
  }

  async function updateSubjects(subjects: string[]): Promise<boolean> {
    const cur = profile.value
    const nextProfile: StudentProfile = {
      name: cur?.name?.trim() || 'Student',
      schoolYear: cur?.schoolYear ?? '',
      locale: cur?.locale ?? 'en',
      subjects,
      notes: cur?.notes ?? ''
    }
    const res = await run(() => api.putProfile(nextProfile))
    if (!res) return false
    profile.value = res.profile
    return true
  }

  /** Saves name / school year / locale / subjects / notes in one go. Returns the saved profile or null. */
  async function saveProfile(next: StudentProfile): Promise<StudentProfile | null> {
    const res = await run(() => api.putProfile(next))
    if (!res) return null
    profile.value = res.profile
    await switchLocale(res.profile.locale)
    return res.profile
  }

  /** Renames a subject everywhere (profile, exams, items), then reloads. */
  async function renameSubject(from: string, to: string): Promise<{ examCount: number; itemCount: number } | null> {
    const res = await run(() => api.renameSubject(from, to))
    if (!res) return null
    await reload()
    try {
      const p = await api.getProfile()
      if (p.profile) profile.value = p.profile
    } catch {
      // profile refresh is best effort
    }
    return { examCount: res.examCount, itemCount: res.itemCount }
  }

  /** Applies an option from /api/agenda/propose. Returns the raw error code so the caller can react to `agenda_changed`. */
  async function scheduleAgenda(b: Parameters<typeof api.agendaSchedule>[0]): Promise<{ applied: number } | { code: string }> {
    let res: { applied: number }
    try {
      res = await api.agendaSchedule(b)
    } catch (e) {
      return { code: e instanceof ApiError ? e.code : 'network' }
    }
    try {
      await reload()
      const p = await api.getProfile()
      if (p.profile) profile.value = p.profile
    } catch {
      // saved already; refreshing is best effort
    }
    dispatch({ source: 'app', type: 'reshuffle_applied' })
    notify(t('ui.assistant.changesApplied', { count: res.applied }))
    return res
  }

  /** Removes one of the student's own study rules, through propose -> schedule like every agenda change. */
  async function removeRule(rule: { id: number; remark: string }): Promise<boolean> {
    const proposal = await run(() => api.agendaPropose([{ op: 'remove_rule', summary: rule.remark, ruleId: rule.id }]))
    if (!proposal) return false
    const option = proposal.options.find((o) => !o.needsOverride)
    if (!option) {
      notify(errorText(proposal.assessment.error ?? 'generic'))
      return false
    }
    const res = await scheduleAgenda({ changes: option.changes, fingerprint: proposal.fingerprint })
    if ('code' in res) {
      if (res.code !== 'pin_required') notify(errorText(res.code))
      return false
    }
    return true
  }

  async function removeExam(id: number): Promise<boolean> {
    const res = await run(() => api.deleteExam(id))
    if (!res) return false
    await reload()
    dispatch({ source: 'app', type: 'reshuffle_applied' })
    return true
  }

  async function removeMemory(id: number): Promise<boolean> {
    const res = await run(() => api.deleteMemory(id))
    if (!res) return false
    if (profile.value?.memories) {
      profile.value = { ...profile.value, memories: profile.value.memories.filter((m) => m.id !== id) }
    }
    return true
  }

  return {
    snapshot,
    surface,
    streak,
    profile,
    today,
    status,
    loadError,
    toast,
    assistantOpen,
    checkinDismissedDate,
    dismissCheckin,
    chatLog,
    chatSessionId,
    setChatSession,
    restoreChat,
    openChat,
    chatEpoch,
    resetChat,
    checkinReply,
    requestCheckin,
    activeTaskId,
    activeBookScope,
    openTaskBook,
    closeTaskBook,
    madeProgressIds,
    hasMadeProgress,
    markMadeProgress,
    notify,
    dispatch,
    applyAgentReply,
    init,
    resetAll,
    logout,
    reload,
    switchLocale,
    removeMemory,
    toggleDone,
    parkItem,
    moveItem,
    addItem,
    addItemsBatch,
    updateItem,
    updateItemNotes,
    removeItem,
    setDayType,
    setDayTypeRange,
    setDayCapacity,
    setDayCapacityRange,
    applyReshuffle,
    saveExam,
    updateExam,
    updateSubjects,
    saveProfile,
    renameSubject,
    scheduleAgenda,
    handCard,
    answerHandCard,
    removeRule,
    removeExam
  }
}
