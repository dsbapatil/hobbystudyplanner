import type {
  DayType,
  IsoDate,
  ProposedChange,
  ScheduleSnapshot,
  StudentProfile,
  StudyItem,
  StudySession,
  TaskKind,
  HomeEvent,
  HomeState
} from '#shared/types/planner'
import { summarizeChange } from '#shared/utils/change-summary'
import { dateRange } from '#shared/utils/dates'
import type { AgendaOption, ProposeResult } from '#shared/utils/engine'
import type { ComponentSpec, Screen } from '#shared/ui/components'
import { pickSilentOption } from '#shared/utils/hand-edit'
import { defaultDayType } from '#shared/utils/rules'
import { findFirstFreeDate } from '#shared/utils/slots'
import type { NoteDraft } from '#shared/utils/notes'
import { pageOf, type OpenTarget } from '#shared/utils/open-target'
import { initialHome, overdueExamPrep, resolveHome } from '#shared/utils/home'
import { unfinishedToday } from '#shared/utils/move-day'
import { MAX_CHANGES as MAX_REQUEST_CHANGES } from '#shared/utils/changes'
import { clampItemMinutes } from '#shared/utils/workload'
import { ApiError, useApi, type CopilotReply, type InitData } from './useApi'

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

/** A proposal held in UI memory (never stored in the DB, 04-components.md). */
export interface ActiveProposal {
  id: string
  status: ProposeResult['status']
  options: AgendaOption[]
  error: string
  reason?: string
  hint?: string
  title?: string
}

type ProposalChoice = { option: AgendaOption } | { dates: IsoDate[] } | null
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never
type ChangeBody = DistributiveOmit<ProposedChange, 'summary'>

/** Resolves the open proposal modal. Module level: browser-only, functions cannot live in useState. */
let resolveProposal: ((choice: ProposalChoice) => void) | null = null

/** The notebooks on screen, the one on top last. Each takes a draft from Levi when the note is in it. */
const openBooks: ((draft: NoteDraft) => Promise<boolean>)[] = []

export interface ChatProposalState {
  options: AgendaOption[]
  error: string
  busy: boolean
}
let chatProposalHandlers: { apply: (option: AgendaOption) => void; dismiss: () => void } | null = null

/**
 * The single place that holds the schedule and the home screen state, and the only place that changes the screen.
 * Pattern for every mutation: call the API -> reload the snapshot -> dispatch the matching event
 * to the shared rules (`resolveHome`). Components never set the banner or focus date themselves.
 */
export function usePlanner() {
  const api = useApi()
  const resetAll = usePlannerReset()
  const router = useRouter()
  const { t, setLocale } = useI18n()
  const { errorText, formatDate } = useUiText()

  const snapshot = useState<ScheduleSnapshot | null>('planner.snapshot', () => null)
  const home = useState<HomeState | null>('planner.home', () => null)
  const activeScreen = useState<Screen | null>('planner.screen', () => null)
  /** What the page that opens next should start on. The page takes it once, so nothing lingers. */
  const openTarget = useState<OpenTarget | null>('planner.openTarget', () => null)
  /** A draft from Levi for a note that is about to open. */
  const pendingDraft = useState<NoteDraft | null>('planner.pendingDraft', () => null)
  const streak = useState<number>('planner.streak', () => 0)
  const profile = useState<StudentProfile | null>('planner.profile', () => null)
  const agentEnabled = useState<boolean>('planner.agentEnabled', () => Boolean(useRuntimeConfig().public.agentEnabled))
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
  /** The day this browser asked for the check-in, so it does not ask again on every page. The server keeps the real date. */
  const checkinDay = useState<string>('planner.checkinDay', () => '')
  const checkinInFlight = useState<boolean>('planner.checkinInFlight', () => false)
  /** Bumped by resetChat(); in-flight replies compare it and drop themselves when stale. */
  const chatEpoch = useState<number>('planner.chatEpoch', () => 0)
  const madeProgressIds = useState<number[]>('planner.madeProgressIds', () => [])
  const progressLoaded = useState<boolean>('planner.progressLoaded', () => false)
  const activeProposal = useState<ActiveProposal | null>('planner.activeProposal', () => null)
  const chatProposal = useState<ChatProposalState | null>('planner.chatProposal', () => null)
  /** A hand-made change is being checked, decided on or saved. New ones are refused, so a double tap cannot add twice. */
  const handBusy = useState<boolean>('planner.handBusy', () => false)
  /** The engine is working out a hand-made change: Levi shows a "let me think" bubble. */
  const engineThinking = useState<boolean>('planner.engineThinking', () => false)

  function setChatProposal(
    state: ChatProposalState | null,
    handlers?: { apply: (option: AgendaOption) => void; dismiss: () => void }
  ) {
    chatProposal.value = state
    chatProposalHandlers = state ? (handlers ?? chatProposalHandlers) : null
  }

  function applyChatProposal(option: AgendaOption) {
    chatProposalHandlers?.apply(option)
  }

  function dismissChatProposal() {
    chatProposalHandlers?.dismiss()
  }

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
    dispatch({ type: 'progress_made' })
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
    } catch (e) {
      reportClientError('caught', e)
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
   * Proactive Levi message. The server decides: at most once a day per student, and only when there is something to say.
   * Silent on failure. Skips when the student already chatted.
   */
  async function requestCheckin(): Promise<boolean> {
    if (!import.meta.client || checkinInFlight.value) return false
    if (status.value !== 'ready' || !snapshot.value || !today.value) return false
    if (chatLog.value.some((m) => m.role === 'user')) return false
    if (checkinDay.value === today.value) return false
    checkinDay.value = today.value
    checkinInFlight.value = true
    const epoch = chatEpoch.value
    try {
      const reply = await api.copilotCheckin()
      if (reply.skipped || !reply.replyText?.trim()) return false
      if (epoch !== chatEpoch.value) return false
      // The student may have started chatting while we waited: don't interleave.
      if (chatLog.value.some((m) => m.role === 'user')) return false
      chatLog.value.push({ role: 'assistant', text: reply.replyText })
      if (reply.sessionId) setChatSession(reply.sessionId)
      checkinReply.value = reply
      // Only sets the assistant text; never navigate the student unprompted.
      dispatch({ type: 'agent_reply', replyText: reply.replyText })
      return true
    } catch (e) {
      reportClientError('caught', e)
      return false
    } finally {
      checkinInFlight.value = false
    }
  }

  /**
   * Start a fresh chat: clears the log and bumps the epoch so CornerAssistant drops its pending
   * proposals/draft/loading state and late Gemini replies are ignored. Never touches the plan,
   * or triggers a new check-in.
   */
  function resetChat() {
    chatEpoch.value++
    chatLog.value = []
    checkinReply.value = null
    setChatSession(null)
  }

  function openModal(spec: ComponentSpec) {
    // 05-layouts.md: a modal never opens on top of another modal.
    activeScreen.value = { layout: 'modal', components: [spec], source: 'human' }
  }

  function openTaskBook(id: number, scope?: 'day' | 'exam' | 'subject') {
    openModal({ name: 'TaskBookCard', props: { taskId: id, ...(scope ? { scope } : {}) } })
  }

  function openTopicBook(topicId: number) {
    openModal({ name: 'TaskBookCard', props: { topicId } })
  }

  /** Opens an existing place in the app: its page on the right exam, subject or dates, or the notebook pop-up. */
  async function openPlace(target: OpenTarget) {
    if (target.open === 'task') return openTaskBook(target.taskId, 'day')
    if (target.open === 'topic') return openTopicBook(target.topicId)
    closeModal()
    if (target.open === 'day' || target.open === 'calendar') dispatch({ type: 'date_selected', date: target.date })
    const page = pageOf(target)!
    openTarget.value = target
    if (router.currentRoute.value.path !== page) await router.push(page)
  }

  /** Puts a draft from Levi in its note, unsaved: in the notebook on screen, or in one that opens for it. */
  async function placeNoteDraft(draft: NoteDraft) {
    if (await openBooks.at(-1)?.(draft)) return
    pendingDraft.value = draft
    if (draft.taskId != null) openTaskBook(draft.taskId)
    else if (draft.topicId != null) openTopicBook(draft.topicId)
  }

  /** For the notebook itself. Call in setup. */
  function onNoteDraft(take: (draft: NoteDraft) => Promise<boolean>) {
    onMounted(() => openBooks.push(take))
    onBeforeUnmount(() => openBooks.splice(openBooks.indexOf(take), 1))
  }

  /** For the page itself: hands over its target once, now and whenever a new one comes while the page is open. */
  function onOpenTarget<K extends OpenTarget['open']>(kind: K, use: (target: Extract<OpenTarget, { open: K }>) => void) {
    watch(openTarget, (target) => {
      if (target?.open !== kind) return
      openTarget.value = null
      use(target as Extract<OpenTarget, { open: K }>)
    }, { immediate: true })
  }

  function closeModal() {
    if (activeScreen.value?.layout === 'modal') {
      activeScreen.value = null
      if (resolveProposal) answerProposal(null)
    }
  }

  function notify(text: string) {
    const id = Date.now()
    toast.value = { id, text }
    setTimeout(() => {
      if (toast.value?.id === id) toast.value = null
    }, 4500)
  }

  function resetScreen() {
    activeScreen.value = null
  }

  function dispatch(event: HomeEvent) {
    if (!snapshot.value || !home.value) return
    if (event.type === 'reset' || event.type === 'date_selected') activeScreen.value = null
    home.value = resolveHome(event, home.value, snapshot.value)
  }

  /** Applies an agent reply: opens the place Levi picked, sets the assistant text, and moves to the home page when it points at a day. */
  async function applyAgentReply(reply: CopilotReply) {
    if (!snapshot.value || !home.value) await init()
    if (reply.settingsUpdated) await reload()
    if (reply.remembered?.length) {
      notify(t('ui.assistant.remembered', { count: reply.remembered.length }))
    }
    // A place the student asked to see goes before the day of a proposed task.
    const ui = reply.screen ? undefined : reply.uiAction
    const place = reply.screen ?? (ui?.focusDate ? { open: 'day' as const, date: ui.focusDate } : null)
    if (place && !reply.noteDraft) await openPlace(place)
    if (reply.noteDraft) await placeNoteDraft(reply.noteDraft)
    dispatch({ type: 'agent_reply', replyText: reply.replyText, focusDate: ui?.focusDate })
    if (ui && router.currentRoute.value.path !== '/') await router.push('/')
  }

  function applyData(d: InitData, opened: boolean) {
    snapshot.value = d.snapshot
    streak.value = d.streak
    profile.value = d.profile
    if (typeof d.agentEnabled === 'boolean') agentEnabled.value = d.agentEnabled
    today.value = d.snapshot.today
    if (opened) home.value = resolveHome({ type: 'opened' }, initialHome(d.snapshot.today), d.snapshot)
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
      reportClientError('caught', e)
      if (e instanceof ApiError && e.code === 'pin_required') return
      loadError.value = e instanceof ApiError ? e.code : 'network'
      status.value = 'error'
    }
  }

  /** Ends the session on the server (best effort), wipes all client state and returns to the profile picker. */
  async function logout() {
    try {
      await api.logout()
    } catch (e) {
      reportClientError('caught', e)
      // cookie may already be gone; still leave
    }
    resetAll()
    await router.push('/pin')
  }

  /** Re-reads the schedule, keeping the current home state. */
  async function reload() {
    const d = await api.init()
    applyData(d, false)
  }

  /** Runs a mutation; on failure shows a translated toast. Returns null on failure. */
  async function run<T>(fn: () => Promise<T>, _date?: IsoDate): Promise<T | null> {
    try {
      return await fn()
    } catch (e) {
      reportClientError('caught', e)
      const code = e instanceof ApiError ? e.code : 'network'
      if (code === 'pin_required') return null
      notify(errorText(code, { subject: '' }))
      return null
    }
  }

  // ----- Engine changes (exams, day types, new commitments): same card as Levi's proposals -----

  function change(body: ChangeBody): ProposedChange {
    const summary = snapshot.value ? summarizeChange(body, snapshot.value, profile.value?.locale ?? 'en').slice(0, 300) : ''
    return { ...body, summary } as ProposedChange
  }

  function ask(proposal: Omit<ActiveProposal, 'id'>): Promise<ProposalChoice> {
    resolveProposal?.(null)
    const id = `p-${Date.now()}`
    return new Promise((resolve) => {
      resolveProposal = resolve
      activeProposal.value = { id, ...proposal }
      openModal({ name: 'AgendaOptions', props: { proposalId: id } })
    })
  }

  /** Called by AgendaOptions: the picked option, requested dates (NEEDS_DATES), or null for Cancel. */
  function answerProposal(choice: ProposalChoice) {
    const resolve = resolveProposal
    resolveProposal = null
    activeProposal.value = null
    if (activeScreen.value?.layout === 'modal' && activeScreen.value.components[0]?.name === 'AgendaOptions') {
      activeScreen.value = null
    }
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
    } catch (e) {
      reportClientError('caught', e)
      // saved already; refreshing is best effort
    }
  }

  /**
   * Saves changes through /api/agenda/propose -> /api/agenda/schedule. Saved straight away when there is nothing to
   * decide (unless `confirm`); otherwise AgendaOptions opens in the modal layout. False = nothing was saved.
   */
  function saveChanges(changes: ProposedChange[], date?: IsoDate, title?: string, confirm = false): Promise<boolean> {
    return exclusive(false, async () => {
      let error = ''
      for (;;) {
        engineThinking.value = true
        const res = await run(() => api.agendaPropose(changes), date).finally(() => {
          engineThinking.value = false
        })
        if (!res) return false
        if (res.status === 'BLOCKED' || (res.status !== 'NEEDS_DATES' && !res.options.length)) {
          notify(errorText(res.assessment.error ?? 'generic', { subject: '' }))
          return false
        }
        if (res.status === 'NEEDS_DATES') {
          const choice = await ask({
            status: 'NEEDS_DATES',
            options: [],
            error,
            title
          })
          if (!choice || !('dates' in choice) || !choice.dates.length) return false
          // Re-run with the chosen date applied to the first add_item/update_item if applicable.
          const picked = choice.dates[0]!
          changes = changes.map((c) =>
            c.op === 'add_item'
              ? { ...c, item: { ...c.item, date: picked } }
              : c.op === 'update_item'
                ? { ...c, patch: { ...c.patch, scheduledDate: picked } }
                : c
          )
          continue
        }
        // After `agenda_changed` the student always gets to look again.
        const silent = error || confirm ? null : pickSilentOption(changes, res)
        const choice: ProposalChoice = silent
          ? { option: silent }
          : await ask({ status: res.status, options: res.options, error, title })
        if (!choice || !('option' in choice)) return false
        const { option } = choice
        try {
          await api.agendaSchedule({
            changes: option.changes,
            fingerprint: res.fingerprint
          })
          break
        } catch (e) {
          reportClientError('caught', e)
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

  // ----- Mutations -----
  // Plain edits are saved directly. Only exams (new, new date, topics), day types and new commitments use saveChanges.

  /** Saves a plain edit and reloads. False = nothing was saved (the student saw why). */
  async function saveDirect(fn: () => Promise<unknown>): Promise<boolean> {
    if (!(await run(fn))) return false
    await reload()
    return true
  }

  /** Tick / untick. Returns what happened so the widget can celebrate. */
  async function toggleDone(item: StudyItem): Promise<'done' | 'undone' | 'day_completed' | null> {
    const res = await run(() => api.patchItem(item.id, { status: item.status === 'done' ? 'pending' : 'done' }), item.scheduledDate)
    if (!res) return null
    if (res.item.status === 'done') clearMadeProgress(item.id)
    await reload()
    if (res.dayCompleted) {
      dispatch({ type: 'day_completed' })
      return 'day_completed'
    }
    dispatch({ type: 'task_changed' })
    return res.item.status === 'done' ? 'done' : 'undone'
  }

  /** Moves an item to a date (calendar drag, or rescheduling a parked item): saved directly. */
  async function moveItem(item: StudyItem, date: IsoDate): Promise<boolean> {
    if (item.status === 'pending' && date === item.scheduledDate) return true
    const patch = { scheduledDate: date, ...(item.status !== 'pending' ? { status: 'pending' as const } : {}) }
    if (!(await saveDirect(() => api.patchItem(item.id, patch)))) return false
    dispatch({ type: 'task_changed' })
    return true
  }

  type NewItem = { scheduledDate: IsoDate; subject: string; kind: TaskKind; language?: string | null; topicOrSection: string; examId?: number | null; description?: string; notes?: string; estMinutes?: number }

  /** All new items are one request: they are saved together or not at all. */
  async function addItemsBatch(entries: NewItem[]): Promise<number> {
    if (!entries.length) return 0
    const tasks = entries.map((b) => ({
      date: b.scheduledDate,
      subject: b.subject,
      kind: b.kind,
      ...(b.language ? { language: b.language } : {}),
      topicOrSection: b.topicOrSection,
      examId: b.examId ?? null,
      ...(b.description ? { description: b.description } : {}),
      ...(b.notes ? { notes: b.notes } : {})
    }))
    if (!(await saveDirect(() => api.createTasks(tasks)))) return 0
    dispatch({ type: 'task_changed' })
    return entries.length
  }

  async function addItem(b: NewItem): Promise<boolean> {
    // A new topic for an exam is a change to that exam's plan, so the engine looks at it.
    if (b.kind === 'exam_prep' && b.examId != null) {
      const item = {
        date: b.scheduledDate,
        subject: b.subject,
        kind: b.kind,
        topicOrSection: b.topicOrSection,
        examId: b.examId,
        ...(b.description ? { description: b.description } : {}),
        ...(b.notes ? { notes: b.notes } : {})
      }
      if (!(await saveChanges([change({ op: 'add_item', item })], b.scheduledDate))) return false
      dispatch({ type: 'task_changed' })
      return true
    }
    const res = await run(
      () =>
        api.createTask({
          date: b.scheduledDate,
          subject: b.subject,
          kind: b.kind,
          ...(b.language ? { language: b.language } : {}),
          topicOrSection: b.topicOrSection,
          examId: b.examId ?? null,
          ...(b.description ? { description: b.description } : {}),
          ...(b.notes ? { notes: b.notes } : {})
        }),
      b.scheduledDate
    )
    if (!res) return false
    await reload()
    dispatch({ type: 'task_changed' })
    return true
  }

  /**
   * "+ Add topic" on an exam. No date = the engine's best day. The engine's verdict is always shown: it fits as asked,
   * or what has to move / which day gets longer to make room.
   */
  async function addExamTopic(examId: number, topic: string, date?: IsoDate | null): Promise<boolean> {
    const s = snapshot.value
    const exam = s?.exams.find((e) => e.id === examId)
    if (!s || !exam) return false
    const day = date || findFirstFreeDate({ kind: 'exam_prep', examId, subject: exam.subject, topic }, s)
    if (!day) {
      notify(t('ui.examDashboard.noFreeSlot'))
      return false
    }
    const item = { date: day, subject: exam.subject, kind: 'exam_prep' as const, topicOrSection: topic, examId }
    if (!(await saveChanges([change({ op: 'add_item', item })], day, `${exam.subject} — ${exam.title}`, true))) return false
    dispatch({ type: 'task_changed' })
    return true
  }

  async function updateItem(
    item: StudyItem,
    patch: {
      topicOrSection?: string
      scheduledDate?: IsoDate
      description?: string
      subject?: string
      kind?: TaskKind
      language?: string | null
      examId?: number | null
    }
  ): Promise<boolean> {
    const dateChanged = patch.scheduledDate !== undefined && patch.scheduledDate !== item.scheduledDate
    if (!(await saveDirect(() => api.patchItem(item.id, patch)))) return false
    if (dateChanged) dispatch({ type: 'task_changed' })
    return true
  }

  async function updateItemNotes(item: StudyItem, notes: string): Promise<boolean> {
    const res = await run(() => api.patchItem(item.id, { notes }))
    if (!res) return false
    await reload()
    notify(t('ui.notes.saved'))
    return true
  }

  async function updateTopic(topicId: number, patch: { name?: string; studyNote?: string }): Promise<boolean> {
    const res = await run(() => api.patchTopic(topicId, patch))
    if (!res) return false
    await reload()
    if (patch.studyNote !== undefined) notify(t('ui.notes.saved'))
    return true
  }

  /** Adds a topic to write a note on (or finds the existing one). */
  async function addTopic(subject: string, name: string): Promise<Topic | null> {
    const res = await run(() => api.createTopic(subject, name))
    if (!res) return null
    await reload()
    return res.topic
  }

  async function deleteTopic(topicId: number): Promise<boolean> {
    const res = await run(() => api.deleteTopic(topicId))
    if (!res) return false
    await reload()
    dispatch({ type: 'task_changed' })
    return true
  }

  async function removeItem(item: StudyItem): Promise<boolean> {
    const res = await run(() => api.deleteTask(item.id))
    if (!res) return false
    clearMadeProgress(item.id)
    await reload()
    dispatch({ type: 'task_changed' })
    return true
  }

  function setDay(startDate: IsoDate, endDate: IsoDate, patch: { dayType?: DayType; session?: StudySession; remark?: string }): Promise<boolean> {
    const { dayType, session, remark } = patch
    if (dayType === undefined && session === undefined) return saveDirect(() => api.setDayRemark(startDate, endDate, remark ?? ''))
    return saveChanges([change({ op: 'set_day', startDate, endDate, ...patch })])
  }

  function addCommitment(commitment: { name: string; minutes: number; weekday: number | null; date: IsoDate | null }): Promise<boolean> {
    return saveChanges([change({ op: 'add_commitment', commitment })])
  }

  function deleteCommitment(commitmentId: number): Promise<boolean> {
    return saveDirect(() => api.deleteCommitment(commitmentId))
  }

  async function setDayType(date: IsoDate, dayType: DayType): Promise<boolean> {
    return setDayTypeRange(date, date, dayType)
  }

  /** Marks a range of days. 'normal' puts every day back to what it is without changes (school day, weekend, public holiday). */
  async function setDayTypeRange(startDate: IsoDate, endDate: IsoDate, dayType: DayType | 'normal'): Promise<boolean> {
    const runs: { from: IsoDate; to: IsoDate; type: DayType }[] = []
    for (const date of dateRange(startDate, endDate)) {
      const type = dayType === 'normal' ? defaultDayType(date) : dayType
      const last = runs.at(-1)
      if (last?.type === type) last.to = date
      else runs.push({ from: date, to: date, type })
    }
    if (!(await saveChanges(runs.map((r) => change({ op: 'set_day', startDate: r.from, endDate: r.to, dayType: r.type })), startDate, undefined, true))) return false
    dispatch({ type: 'day_type_changed', date: startDate })
    notify(t('ui.vacation.saved', { count: dateRange(startDate, endDate).length }))
    return true
  }

  /**
   * Moves tasks to `date` through the engine: the card (with the calendar preview) shows where they land, what else
   * has to move and which day gets longer. More tasks than one request can hold go straight to the day.
   */
  function moveThroughEngine(items: StudyItem[], date: IsoDate): Promise<boolean> {
    if (items.length > MAX_REQUEST_CHANGES) return saveDirect(() => api.moveTasks(items.map((i) => i.id), date))
    return saveChanges(items.map((i) => change({ op: 'update_item', itemId: i.id, patch: { scheduledDate: date, ...(i.status === 'spillover' ? { status: 'pending' as const } : {}) } })), date, undefined, true)
  }

  /** Moves exam prep that still needs a day (overdue, on its exam day, or without room earlier) to `date`. */
  async function moveOverdueTo(date: IsoDate): Promise<boolean> {
    const targets = snapshot.value ? overdueExamPrep(snapshot.value) : []
    if (!targets.length) return true
    if (!(await moveThroughEngine(targets, date))) return false
    dispatch({ type: 'plan_saved', what: 'plan' })
    return true
  }

  /** The "catch up" button: puts overdue exam prep on today. */
  function catchUp(): Promise<boolean> {
    return moveOverdueTo(today.value)
  }

  /** "I didn't finish": today's open homework and exam prep goes to the next study day where the rules allow it. */
  async function didntFinish(): Promise<boolean> {
    const s = snapshot.value
    if (!s) return false
    const { date, move, homeworkStays } = unfinishedToday(s)
    const homeworkTip = homeworkStays > 0 ? t('ui.checklist.homeworkStays') : ''
    if (!move.length) {
      notify(homeworkTip || t('banner.nothingToMove'))
      return false
    }
    if (!(await moveThroughEngine(move, date))) return false
    dispatch({ type: 'plan_saved', what: 'plan' })
    notify(`${t('ui.checklist.movedAll', { count: move.length, date: formatDate(date) })} ${homeworkTip}`.trim())
    return true
  }

  /** Creates a new exam and plans its topics through EngineService.propose -> AgendaOptions modal (02-services.md, 07-pages.md). */
  async function addExam(exam: { subject: string; title: string; examDate: IsoDate; color?: string; topics: string[] }): Promise<boolean> {
    if (!(await saveChanges([change({ op: 'add_exam', exam })], exam.examDate, `${exam.subject} — ${exam.title}`, true))) return false
    dispatch({ type: 'plan_saved', what: 'exam' })
    return true
  }

  async function updateExam(id: number, b: { title?: string; subject?: string; examDate?: IsoDate; color?: string }): Promise<boolean> {
    const patch = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined))
    if (!Object.keys(patch).length) return true
    if (b.examDate === undefined) return saveDirect(() => api.patchExam(id, patch))
    const exam = snapshot.value?.exams.find((e) => e.id === id)
    if (!(await saveChanges([change({ op: 'update_exam', examId: id, patch })], b.examDate ?? exam?.examDate, exam ? `${exam.subject} — ${exam.title}` : undefined, true))) return false
    dispatch({ type: 'plan_saved', what: 'plan' })
    return true
  }

  /** Replaces an exam's unfinished topics (add/rename/reorder/remove) and re-plans through propose -> schedule. */
  async function setExamScope(examId: number, topics: string[]): Promise<boolean> {
    const exam = snapshot.value?.exams.find((e) => e.id === examId)
    if (!(await saveChanges([change({ op: 'set_exam_scope', examId, topics })], exam?.examDate, exam ? `${exam.subject} — ${exam.title}` : undefined, true))) return false
    dispatch({ type: 'plan_saved', what: 'plan' })
    return true
  }

  async function updateSubjects(subjects: string[]): Promise<boolean> {
    const cur = profile.value
    const nextProfile: StudentProfile = {
      name: cur?.name?.trim() || 'Student',
      schoolYear: cur?.schoolYear ?? '',
      locale: cur?.locale ?? 'en',
      subjects,
      vocabLanguages: cur?.vocabLanguages ?? [],
      notes: cur?.notes ?? '',
      ...(cur?.settings ? { settings: cur.settings } : {})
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
    try {
      await reload()
    } catch (e) {
      reportClientError('caught', e)
      // profile saved already; refreshing snapshot and default tasks is best effort
    }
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
    } catch (e) {
      reportClientError('caught', e)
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
      reportClientError('caught', e)
      return { code: e instanceof ApiError ? e.code : 'network' }
    }
    try {
      await reload()
      const p = await api.getProfile()
      if (p.profile) profile.value = p.profile
    } catch (e) {
      reportClientError('caught', e)
      // saved already; refreshing is best effort
    }
    dispatch({ type: 'plan_saved', what: 'plan' })
    notify(t('ui.assistant.changesApplied', { count: res.applied }))
    return res
  }

  function removeRule(rule: { id: number }): Promise<boolean> {
    return saveDirect(() => api.deleteRule(rule.id))
  }

  async function removeExam(id: number): Promise<boolean> {
    if (!(await saveDirect(() => api.deleteExam(id)))) return false
    dispatch({ type: 'plan_saved', what: 'plan' })
    return true
  }

  return {
    snapshot,
    home,
    catchUp,
    didntFinish,
    activeScreen,
    resetScreen,
    openModal,
    openPlace,
    onOpenTarget,
    onNoteDraft,
    pendingDraft,
    closeModal,
    streak,
    profile,
    agentEnabled,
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
    openTaskBook,
    openTopicBook,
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
    toggleDone,
    moveItem,
    addItem,
    addItemsBatch,
    updateItem,
    updateItemNotes,
    addTopic,
    addExamTopic,
    updateTopic,
    deleteTopic,
    removeItem,
    setDay,
    addCommitment,
    deleteCommitment,
    setDayType,
    setDayTypeRange,
    addExam,
    updateExam,
    setExamScope,
    updateSubjects,
    saveProfile,
    renameSubject,
    chatProposal,
    setChatProposal,
    applyChatProposal,
    dismissChatProposal,
    scheduleAgenda,
    activeProposal,
    engineThinking,
    answerProposal,
    removeRule,
    removeExam
  }
}
