import type {
  DayType,
  IsoDate,
  ItemCategory,
  ReshuffleOption,
  ScheduleSnapshot,
  StudentProfile,
  StudyItem,
  SurfaceEvent,
  SurfaceState
} from '#shared/types/planner'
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
  const activeTaskId = useState<number | null>('planner.activeTaskId', () => null)
  const activeBookScope = useState<BookScope>('planner.activeBookScope', () => 'subject')

  if (import.meta.client && !checkinDismissedDate.value) {
    try {
      const stored = window.localStorage.getItem('val.checkinDismissedDate')
      if (stored) checkinDismissedDate.value = stored
    } catch {
      // ignore storage errors
    }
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

  /** Applies an agent reply: updates surface state, opens a task notebook, or navigates to the requested screen. */
  async function applyAgentReply(reply: CopilotReply) {
    if (!snapshot.value || !surface.value) await init()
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
    } else if (ui?.view === 'calendar' || reply.targetMode || ui?.focusDate || ui?.openExamWizard) {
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
    try {
      applyData(await api.init(), true)
      status.value = 'ready'
      if (profile.value) await switchLocale(profile.value.locale)
      else await router.replace('/profile')
    } catch (e) {
      if (e instanceof ApiError && e.code === 'pin_required') return
      loadError.value = e instanceof ApiError ? e.code : 'network'
      status.value = 'error'
    }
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
      if (code === 'day_full' && date) dispatch({ source: 'app', type: 'day_full', date })
      const max = date && snapshot.value ? maxSlotsFor(date, snapshot.value.overrides) : 3
      notify(errorText(code, { max, subject: '' }))
      return null
    }
  }

  // ----- Mutations -----

  /** Tick / untick. Returns what happened so the widget can celebrate. */
  async function toggleDone(item: StudyItem): Promise<'done' | 'undone' | 'day_completed' | null> {
    const res = await run(() => api.patchItem(item.id, { status: item.status === 'done' ? 'pending' : 'done' }), item.scheduledDate)
    if (!res) return null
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
  }): Promise<boolean> {
    const res = await run(() => api.createItem(b), b.scheduledDate)
    if (!res) return false
    await reload()
    dispatch({ source: 'app', type: 'item_added', itemId: res.item.id })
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

  async function updateExam(id: number, b: { title?: string; examDate?: IsoDate }): Promise<boolean> {
    const res = await run(() => api.patchExam(id, b))
    if (!res) return false
    await reload()
    dispatch({ source: 'app', type: 'reshuffle_applied' })
    if (res.overdueItemIds.length > 0) notify(t('ui.exams.overdue', { count: res.overdueItemIds.length }))
    return true
  }

  async function removeExam(id: number): Promise<boolean> {
    const res = await run(() => api.deleteExam(id))
    if (!res) return false
    await reload()
    dispatch({ source: 'app', type: 'reshuffle_applied' })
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
    activeTaskId,
    activeBookScope,
    openTaskBook,
    closeTaskBook,
    notify,
    dispatch,
    applyAgentReply,
    init,
    reload,
    switchLocale,
    toggleDone,
    parkItem,
    moveItem,
    addItem,
    addItemsBatch,
    updateItemNotes,
    removeItem,
    setDayType,
    setDayTypeRange,
    applyReshuffle,
    saveExam,
    updateExam,
    removeExam
  }
}
