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
import { CROWDED, dayImpact } from '#shared/utils/day-impact'
import { maxSlotsFor } from '#shared/utils/rules'
import { applySurfacePatch, resolveSurface } from '#shared/utils/surface'
import { ApiError, useApi, type CopilotReply, type InitData } from './useApi'

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'
export type BookScope = 'day' | 'exam' | 'subject'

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
  /** Latest proactive check-in reply; CornerAssistant adopts its proposals (if any) and clears it. */
  const checkinReply = useState<CopilotReply | null>('planner.checkinReply', () => null)
  const checkinInFlight = useState<boolean>('planner.checkinInFlight', () => false)
  /** Bumped by resetChat(); in-flight replies compare it and drop themselves when stale. */
  const chatEpoch = useState<number>('planner.chatEpoch', () => 0)
  const activeTaskId = useState<number | null>('planner.activeTaskId', () => null)
  const activeBookScope = useState<BookScope>('planner.activeBookScope', () => 'subject')
  const madeProgressIds = useState<number[]>('planner.madeProgressIds', () => [])
  const progressLoaded = useState<boolean>('planner.progressLoaded', () => false)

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

  /** Gentle, non-blocking hint after adding or moving a task onto a day that is now too much. */
  function noteIfBusy(date: IsoDate) {
    const s = snapshot.value
    if (!s) return
    const day = dayImpact([date], s, s)[0]
    if (day && CROWDED.includes(day.status)) notify(t('ui.dayBusy'))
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
    const res = await run(() => api.patchItem(item.id, { status: 'pending', scheduledDate: date }), date)
    if (!res) return false
    await reload()
    dispatch({ source: 'app', type: 'item_moved', itemId: item.id })
    return true
  }

  async function addItem(b: {
    scheduledDate: IsoDate
    subject: string
    category: ItemCategory
    topicOrSection: string
    examId?: number | null
    notes?: string
    estMinutes?: number
  }): Promise<boolean> {
    const res = await run(() => api.createItem(b), b.scheduledDate)
    if (!res) return false
    await reload()
    dispatch({ source: 'app', type: 'item_added', itemId: res.item.id })
    noteIfBusy(b.scheduledDate)
    return true
  }

  async function addItemsBatch(
    entries: Array<{ scheduledDate: IsoDate; subject: string; category: ItemCategory; topicOrSection: string; examId?: number | null; notes?: string }>
  ): Promise<number> {
    let created = 0
    let lastId: number | null = null
    for (const entry of entries) {
      const res = await run(() => api.createItem(entry), entry.scheduledDate)
      if (res) {
        created++
        lastId = res.item.id
      }
    }
    if (created > 0 && lastId != null) {
      await reload()
      dispatch({ source: 'app', type: 'item_added', itemId: lastId })
    }
    return created
  }

  async function updateItem(
    item: StudyItem,
    patch: {
      topicOrSection?: string
      scheduledDate?: IsoDate
      status?: ItemStatus
      subject?: string
      category?: ItemCategory
      examId?: number | null
    }
  ): Promise<boolean> {
    const res = await run(() => api.patchItem(item.id, patch), patch.scheduledDate ?? item.scheduledDate)
    if (!res) return false
    await reload()
    if (patch.scheduledDate && patch.scheduledDate !== item.scheduledDate) {
      dispatch({ source: 'app', type: 'item_moved', itemId: item.id })
      noteIfBusy(patch.scheduledDate)
    }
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
    const res = await run(() => api.deleteItem(item.id))
    if (!res) return false
    clearMadeProgress(item.id)
    await reload()
    dispatch({ source: 'app', type: 'item_deleted', itemId: item.id })
    return true
  }

  async function setDayType(date: IsoDate, dayType: DayType): Promise<boolean> {
    return setDayTypeRange(date, date, dayType)
  }

  async function setDayTypeRange(startDate: IsoDate, endDate: IsoDate, dayType: DayType): Promise<boolean> {
    const res = await run(() => api.setDayType(startDate, endDate, dayType))
    if (!res) return false
    await reload()
    dispatch({ source: 'human', type: 'day_type_toggled', date: startDate })
    if (res.parkedItemIds.length > 0) notify(t('ui.vacation.parked', { count: res.parkedItemIds.length }))
    else notify(t('ui.vacation.saved', { count: res.updatedDates.length }))
    return true
  }

  async function setDayCapacity(date: IsoDate, maxSlots: number): Promise<boolean> {
    return setDayCapacityRange(date, date, maxSlots)
  }

  async function setDayCapacityRange(startDate: IsoDate, endDate: IsoDate, maxSlots: number, dayType?: DayType): Promise<boolean> {
    const res = await run(() => api.setDayCapacity(startDate, endDate, maxSlots, dayType))
    if (!res) return false
    await reload()
    dispatch({ source: 'human', type: 'day_capacity_changed', date: startDate, maxSlots })
    return true
  }

  async function applyReshuffle(option: ReshuffleOption): Promise<boolean> {
    const res = await run(() => api.applyReshuffle(option.moves))
    if (!res) return false
    await reload()
    dispatch({ source: 'app', type: 'reshuffle_applied' })
    return true
  }

  /** Saves a draft as an exam. Returns the topics that no longer fit (dropped by the server), or null on failure. */
  async function saveExam(draft: Parameters<typeof api.confirmExam>[0]): Promise<string[] | null> {
    const res = await run(() => api.confirmExam(draft))
    if (!res) return null
    await reload()
    dispatch({ source: 'app', type: 'exam_saved' })
    if (res.droppedTopics.length > 0) notify(t('ui.draft.dropped', { count: res.droppedTopics.length }))
    return res.droppedTopics
  }

  async function updateExam(id: number, b: { title?: string; subject?: string; examDate?: IsoDate; color?: string }): Promise<number[] | null> {
    const res = await run(() => api.patchExam(id, b))
    if (!res) return null
    await reload()
    dispatch({ source: 'app', type: 'reshuffle_applied' })
    if (res.overdueItemIds.length > 0) notify(t('ui.exams.overdue', { count: res.overdueItemIds.length }))
    return res.overdueItemIds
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

  /** Applies a batch of agent-proposed changes atomically. Returns `{ applied }` or `{ error }` (already translated). */
  async function applyChanges(changes: ProposedChange[]): Promise<{ applied: number } | { error: string }> {
    if (changes.length === 0) return { applied: 0 }
    let res: { applied: number }
    try {
      res = await api.applyChanges(changes)
    } catch (e) {
      const code = e instanceof ApiError ? e.code : 'network'
      return { error: errorText(code, { max: 3, subject: '' }) }
    }
    await reload()
    try {
      const p = await api.getProfile()
      if (p.profile) profile.value = p.profile
    } catch {
      // best effort
    }
    dispatch({ source: 'app', type: 'reshuffle_applied' })
    notify(t('ui.assistant.changesApplied', { count: res.applied }))
    return { applied: res.applied }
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
    applyChanges,
    removeExam
  }
}
