<script setup lang="ts">
import type { ProposedChange } from '#shared/types/planner'
import type { AgendaOption, ProposeParams } from '#shared/utils/engine'
import { ApiError, type ChatSummary, type CopilotReply, type OpenProposal, type ProposedItem } from '~/composables/useApi'

const { t } = useI18n()
const { chatSessionId, setChatSession, restoreChat, openChat, home, assistantOpen, openModal, applyAgentReply, requestCheckin, checkinReply, status, today, chatEpoch, resetChat, addItem, updateSubjects, scheduleAgenda, setChatProposal, notify } = usePlanner()
const { tt, formatDate, errorText } = useUiText()
const { describeOptions } = useAgendaText()
const api = useApi()
const route = useRoute()

// What the student was working on before they turned to the chat goes along with every question.
let stopTracking: (() => void) | undefined
onMounted(() => (stopTracking = trackUiFocus()))
onBeforeUnmount(() => stopTracking?.())

const open = assistantOpen
const input = ref('')
const sending = ref(false)
// Friendly progress line shown in Levi's typing bubble (a translation key chosen by the server).
const PROGRESS_THINKING = 'ui.assistant.progress.thinking'
const progressKey = ref(PROGRESS_THINKING)
// Screen readers get the same line, but at most every ~1.5 s so they are not spammed.
const liveKey = ref(PROGRESS_THINKING)
let liveTimer: ReturnType<typeof setTimeout> | undefined
let liveAt = 0
function setProgress(key: string) {
  if (!key.startsWith('ui.assistant.progress.')) key = 'ui.assistant.progress.generic'
  progressKey.value = key
  const wait = Math.max(0, liveAt + 1500 - Date.now())
  clearTimeout(liveTimer)
  liveTimer = setTimeout(() => {
    liveKey.value = progressKey.value
    liveAt = Date.now()
  }, wait)
}
function resetProgress() {
  clearTimeout(liveTimer)
  progressKey.value = liveKey.value = PROGRESS_THINKING
  liveAt = Date.now()
}
onBeforeUnmount(() => clearTimeout(liveTimer))
const comingSoon = ref(false)
const { chatLog: log } = usePlanner()
const pendingItem = ref<ProposedItem | null>(null)
const confirmingItem = ref(false)
const pendingSubjects = ref<string[] | null>(null)
const confirmingSubjects = ref(false)
interface AgendaCard {
  /** What Levi asked for, kept so it can be proposed again if the agenda changed in the meantime. */
  request: { changes: ProposedChange[]; params?: ProposeParams }
  options: AgendaOption[]
  fingerprint: string
}
const agendaCard = shallowRef<AgendaCard | null>(null)
const confirmingChanges = ref(false)
const changesError = ref('')
const logEl = ref<HTMLElement | null>(null)
const inputEl = ref<HTMLTextAreaElement | null>(null)

const prompt = computed(() => tt(home.value?.assistantPrompt) || t('ui.assistant.hello'))

// ---- Shell state (presentation only) ----
const STORAGE_KEY = 'val.chat.v1'
const MARGIN = 16
const MIN_W = 320
const MIN_H = 360
const DEFAULT_W = 400
const DEFAULT_H = 560
const maximized = ref(false)
const size = ref({ w: DEFAULT_W, h: DEFAULT_H })
const unread = ref(false)
const vw = ref(1280)
const vh = ref(800)
const resizing = ref(false)
const hydrated = ref(false)

const isMobile = computed(() => vw.value < 640)
// Bottom offset leaves room for the mobile bottom nav (~5rem).
const bottomOffset = computed(() => (isMobile.value ? 80 : MARGIN))
const maxW = computed(() => Math.max(MIN_W, vw.value - MARGIN * 2))
const maxH = computed(() => Math.max(MIN_H, vh.value - bottomOffset.value - MARGIN))

const panelStyle = computed(() => {
  const safe = {
    right: 'calc(1rem + env(safe-area-inset-right))',
    bottom: `calc(${bottomOffset.value}px + env(safe-area-inset-bottom))`
  }
  if (isMobile.value) {
    return { ...safe, left: 'calc(0.5rem + env(safe-area-inset-left))', right: 'calc(0.5rem + env(safe-area-inset-right))', height: `${Math.min(maxH.value, Math.round(vh.value * 0.8))}px` }
  }
  const w = maximized.value ? Math.min(vw.value * 0.9, 900) : size.value.w
  const h = maximized.value ? vh.value * 0.85 : size.value.h
  return { ...safe, width: `${Math.round(Math.min(Math.max(w, MIN_W), maxW.value))}px`, height: `${Math.round(Math.min(Math.max(h, MIN_H), maxH.value))}px` }
})
const launcherStyle = computed(() => ({
  right: 'calc(1rem + env(safe-area-inset-right))',
  bottom: `calc(${bottomOffset.value}px + env(safe-area-inset-bottom))`
}))

function measure() {
  vw.value = window.innerWidth
  vh.value = window.innerHeight
}

function save() {
  if (!import.meta.client || !hydrated.value) return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ open: open.value, maximized: maximized.value, w: size.value.w, h: size.value.h }))
  } catch {
    /* storage unavailable: ignore */
  }
}

onMounted(() => {
  measure()
  window.addEventListener('resize', measure)
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const s = JSON.parse(raw)
      if (typeof s.w === 'number' && typeof s.h === 'number') size.value = { w: s.w, h: s.h }
      maximized.value = s.maximized === true
      if (s.open === true) open.value = true
    }
  } catch {
    /* ignore corrupt storage */
  }
  hydrated.value = true
  if (open.value) focusInput()
})
onBeforeUnmount(() => {
  if (import.meta.client) window.removeEventListener('resize', measure)
})

watch([open, maximized, size], save, { deep: true })

function focusInput() {
  nextTick(() => inputEl.value?.focus({ preventScroll: true }))
}

watch(open, (v) => {
  if (v) {
    unread.value = false
    focusInput()
    scrollLog()
  }
})

watch(
  () => log.value.length,
  () => {
    const last = log.value[log.value.length - 1]
    if (!open.value && last?.role === 'assistant') unread.value = true
    scrollLog()
  }
)

// Proactive check-in: asked for after the snapshot loads, and again when a new day starts while the app stays open.
watch(
  () => [status.value, hydrated.value, today.value] as const,
  ([st, h]) => {
    if (st === 'ready' && h) void restoreChat().then(requestCheckin)
  },
  { immediate: true }
)
watch(checkinReply, (reply) => {
  if (!reply) return
  pendingItem.value = reply.proposedItem ?? null
  pendingSubjects.value = reply.proposedSubjects ?? null
  if (reply.proposedChanges?.length) void propose({ changes: reply.proposedChanges, params: reply.proposeParams })
  checkinReply.value = null
})

function hide() {
  open.value = false
}

function toggleMaximize() {
  maximized.value = !maximized.value
  scrollLog()
}

// Drag the top-left corner: the panel is anchored bottom-right, so growing = moving the handle up/left.
function startResize(e: PointerEvent) {
  if (maximized.value || isMobile.value) return
  const target = e.currentTarget as HTMLElement
  target.setPointerCapture(e.pointerId)
  resizing.value = true
  const sx = e.clientX
  const sy = e.clientY
  const sw = size.value.w
  const sh = size.value.h
  const onMove = (ev: PointerEvent) => {
    size.value = {
      w: Math.round(Math.min(Math.max(sw + (sx - ev.clientX), MIN_W), maxW.value)),
      h: Math.round(Math.min(Math.max(sh + (sy - ev.clientY), MIN_H), maxH.value))
    }
  }
  const onUp = () => {
    resizing.value = false
    target.removeEventListener('pointermove', onMove)
    target.removeEventListener('pointerup', onUp)
    target.removeEventListener('pointercancel', onUp)
  }
  target.addEventListener('pointermove', onMove)
  target.addEventListener('pointerup', onUp)
  target.addEventListener('pointercancel', onUp)
}

function onResizeKey(e: KeyboardEvent) {
  const step = e.shiftKey ? 40 : 16
  const dw = e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0
  const dh = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0
  if (!dw && !dh) return
  e.preventDefault()
  size.value = {
    w: Math.min(Math.max(size.value.w + dw, MIN_W), maxW.value),
    h: Math.min(Math.max(size.value.h + dh, MIN_H), maxH.value)
  }
}

// Auto-growing textarea: min 2 rows, max 8 rows (24px line height + 24px vertical padding).
const LINE = 24
function autoGrow() {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(Math.max(el.scrollHeight, LINE * 2 + 24), LINE * 8 + 24)}px`
}
watch(input, () => nextTick(autoGrow))

function onInputKey(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send(input.value)
  }
}

const quickReplies = computed(() => [
  { label: t('ui.assistant.quick.today'), text: t('ui.assistant.quick.todayMsg') },
  { label: t('ui.assistant.quick.move'), text: t('ui.assistant.quick.moveMsg') },
  { label: t('ui.assistant.quick.exam'), text: t('ui.assistant.quick.examMsg') }
])

function scrollLog() {
  nextTick(() => {
    if (logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight
  })
}

async function send(message: string) {
  const text = message.trim()
  if (!text || sending.value) return
  sending.value = true
  resetProgress()
  comingSoon.value = false
  const history = [...log.value]
  const sentCard = agendaCard.value
  const openProposal = sentCard?.options.length ? describeCard(sentCard) : null
  const epoch = chatEpoch.value
  const stale = () => epoch !== chatEpoch.value
  confirmingReset.value = false
  log.value.push({ role: 'user', text })
  input.value = ''
  scrollLog()
  try {
    const reply = await api.copilotStream(text, history, setProgress, chatSessionId.value, openProposal, readUiContext(route.path))
    if (stale()) return
    if (reply.sessionId) setChatSession(reply.sessionId)
    log.value.push({ role: 'assistant', text: reply.replyText })
    pendingItem.value = reply.proposedItem ?? null
    pendingSubjects.value = reply.proposedSubjects ?? null
    scrollLog()
    // The agent only proposes; the app validates and decides what view/widget changes.
    await applyAgentReply(reply)
    if (stale()) return
    await handleAgendaReply(reply, sentCard)
    // On a phone the chat covers the page: step aside so the student sees what Levi opened.
    if ((reply.screen || reply.noteDraft) && isMobile.value && !agendaCard.value && !pendingItem.value && !pendingSubjects.value) {
      hide()
      unread.value = true
    }
  } catch (e) {
    reportClientError('caught', e)
    if (stale()) return
    if (e instanceof ApiError && (e.status === 404 || e.code === 'not_found')) comingSoon.value = true
    else if (!(e instanceof ApiError && e.code === 'pin_required')) notify(t('ui.assistant.failed'))
  } finally {
    if (!stale()) {
      sending.value = false
      scrollLog()
      if (open.value) focusInput()
    }
  }
}

// ---- Past chats ----
const showingChats = ref(false)
const chats = ref<ChatSummary[]>([])
const loadingChats = ref(false)
const deletingId = ref<string | null>(null)

async function toggleChats() {
  showingChats.value = !showingChats.value
  deletingId.value = null
  if (!showingChats.value) return
  loadingChats.value = true
  try {
    chats.value = (await api.listChats()).sessions
  } catch (e) {
    reportClientError('caught', e)
    notify(t('ui.assistant.chatsFailed'))
  } finally {
    loadingChats.value = false
  }
}
async function pickChat(id: string) {
  try {
    await openChat(id)
    showingChats.value = false
    scrollLog()
  } catch (e) {
    reportClientError('caught', e)
    notify(t('ui.assistant.chatsFailed'))
  }
}
async function removeChat(id: string) {
  // First tap arms the button, second tap deletes.
  if (deletingId.value !== id) {
    deletingId.value = id
    return
  }
  deletingId.value = null
  try {
    await api.deleteChat(id)
    chats.value = chats.value.filter((c) => c.id !== id)
    if (chatSessionId.value === id) resetChat()
  } catch (e) {
    reportClientError('caught', e)
    notify(t('ui.assistant.chatsFailed'))
  }
}

// ---- Start a new chat (state owned by usePlanner.resetChat; this only clears local widget state) ----
const confirmingReset = ref(false)
const resetYesEl = ref<HTMLButtonElement | null>(null)

function askReset() {
  confirmingReset.value = true
  scrollLog()
  nextTick(() => resetYesEl.value?.focus({ preventScroll: true }))
}
function cancelReset() {
  confirmingReset.value = false
  focusInput()
}
function doReset() {
  resetChat()
  focusInput()
}
watch(chatEpoch, () => {
  confirmingReset.value = false
  sending.value = false
  comingSoon.value = false
  input.value = ''
  pendingItem.value = null
  pendingSubjects.value = null
  proposeSeq++
  agendaCard.value = null
  changesError.value = ''
  confirmingItem.value = false
  confirmingSubjects.value = false
  confirmingChanges.value = false
})

async function confirmProposedItem() {
  const item = pendingItem.value
  if (!item || confirmingItem.value) return
  confirmingItem.value = true
  const ok = await addItem({
    scheduledDate: item.date,
    subject: item.subject,
    kind: item.kind,
    language: item.language,
    topicOrSection: item.topicOrSection,
    examId: item.examId,
    notes: item.notes,
    estMinutes: item.estMinutes
  })
  confirmingItem.value = false
  if (ok) {
    pendingItem.value = null
    notify(t('ui.assistant.itemAdded'))
  }
}

// ---- Agenda changes: Levi asks, /api/agenda/propose works out the options, the student picks one ----
let proposeSeq = 0

function describeCard(card: AgendaCard): OpenProposal {
  return describeOptions(card.options)
}

async function propose(request: AgendaCard['request']) {
  const seq = ++proposeSeq
  const epoch = chatEpoch.value
  agendaCard.value = null
  changesError.value = ''
  try {
    const res = await api.agendaPropose(request.changes, request.params)
    if (seq !== proposeSeq || epoch !== chatEpoch.value) return
    agendaCard.value = { request, options: res.options, fingerprint: res.fingerprint }
    if (res.assessment.status === 'invalid') changesError.value = errorText(res.assessment.error ?? 'generic', { subject: '' })
  } catch (e) {
    reportClientError('caught', e)
    if (seq !== proposeSeq || epoch !== chatEpoch.value) return
    const code = e instanceof ApiError ? e.code : 'network'
    if (code === 'pin_required') return
    agendaCard.value = { request, options: [], fingerprint: '' }
    changesError.value = errorText(code)
  }
  scrollLog()
}

/** Saves one option exactly as it was shown. */
async function applyOption(option: AgendaOption) {
  const card = agendaCard.value
  if (!card || confirmingChanges.value) return
  const epoch = chatEpoch.value
  confirmingChanges.value = true
  changesError.value = ''
  const res = await scheduleAgenda({
    changes: option.changes,
    fingerprint: card.fingerprint,
    ...(card.request.params?.direct ? { direct: true } : {})
  })
  if (epoch !== chatEpoch.value) return
  confirmingChanges.value = false
  if (agendaCard.value !== card) return
  if (!('code' in res)) {
    agendaCard.value = null
  } else if (res.code === 'agenda_changed') {
    await propose(card.request)
    if (agendaCard.value && !changesError.value) changesError.value = errorText('agenda_changed')
  } else if (res.code !== 'pin_required') {
    changesError.value = errorText(res.code, { subject: '' })
  }
  scrollLog()
}

watch([agendaCard, changesError, confirmingChanges], ([card, err, busy]) => {
  if (card) {
    setChatProposal({ options: card.options, error: err, busy }, { apply: applyOption, dismiss: dismissAgendaCard })
  } else {
    setChatProposal(null)
  }
})
onBeforeUnmount(() => setChatProposal(null))

async function handleAgendaReply(reply: CopilotReply, sentCard: AgendaCard | null) {
  const wanted = reply.applyOption
  if (wanted && sentCard && agendaCard.value === sentCard) {
    const option = sentCard.options.find((o) => o.id === wanted.id)
    if (option) await applyOption(option)
  }
  // Another kind of proposal replaces the card, or a later "yes" would save the old one. A plain answer leaves it,
  // so the student can ask about it first.
  if (!wanted && (reply.proposedItem || reply.proposedSubjects)) {
    proposeSeq++
    agendaCard.value = null
    changesError.value = ''
  }
  if (reply.proposedChanges?.length) await propose({ changes: reply.proposedChanges, params: reply.proposeParams })
}

function dismissAgendaCard() {
  if (agendaCard.value?.options.length) api.proposalRejected('edit_plan')
  agendaCard.value = null
  changesError.value = ''
}

async function confirmProposedSubjects() {
  const list = pendingSubjects.value
  if (!list || confirmingSubjects.value) return
  confirmingSubjects.value = true
  const ok = await updateSubjects(list)
  confirmingSubjects.value = false
  if (ok) {
    pendingSubjects.value = null
    notify(t('ui.assistant.subjectsUpdated'))
  }
}
</script>

<template>
  <div data-ui-ignore>
    <Transition name="val-panel">
      <section
        v-if="open"
        role="dialog"
        :aria-label="t('ui.assistant.dialogLabel')"
        class="val-panel fixed z-40 flex flex-col overflow-hidden rounded-3xl border border-white/70 bg-white text-base text-slate-800 dark:border-slate-600/60 dark:bg-slate-800 dark:text-slate-100"
        :class="{ 'val-resizing': resizing }"
        :style="panelStyle"
        @keydown.esc.stop="hide"
      >
        <!-- Resize handle (top-left, panel is anchored bottom-right) -->
        <div
          v-if="!maximized && !isMobile"
          class="absolute left-0 top-0 z-10 flex size-8 cursor-nwse-resize touch-none items-start justify-start rounded-br-2xl p-1.5 text-slate-500 hover:text-indigo-700 focus-visible:outline-2 focus-visible:outline-indigo-600 dark:text-slate-300"
          role="separator"
          tabindex="0"
          :aria-label="t('ui.assistant.resize')"
          @pointerdown.prevent="startResize"
          @keydown="onResizeKey"
        >
          <svg viewBox="0 0 12 12" class="size-3.5" aria-hidden="true"><path d="M1 11 L11 1 M1 6 L6 1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none" /></svg>
        </div>

        <!-- Header -->
        <header class="flex items-center gap-3 bg-gradient-to-r from-indigo-200 via-violet-200 to-pink-200 px-4 py-3 pl-8 text-slate-900 dark:from-indigo-900 dark:via-violet-900 dark:to-fuchsia-900 dark:text-white">
          <span class="size-14 shrink-0 rounded-full bg-white/70 p-0.5 shadow-sm dark:bg-white/20">
            <ValMascot :mood="sending ? 'thinking' : 'happy'" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-lg font-extrabold leading-tight">Levi</p>
            <p class="truncate text-sm font-medium opacity-80" aria-live="polite">{{ sending ? t('ui.assistant.thinking') : t('ui.assistant.status') }}</p>
          </div>
          <button
            type="button"
            class="val-icon-btn"
            :aria-label="t('ui.assistant.pastChats')"
            :title="t('ui.assistant.pastChats')"
            :aria-pressed="showingChats"
            :disabled="sending"
            @click="toggleChats"
          >
            <svg viewBox="0 0 24 24" class="size-5" aria-hidden="true"><path d="M12 8v4l3 2M3.5 12a8.5 8.5 0 1 0 2.6-6.1M3.5 4v4h4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
          <button
            v-if="log.length > 0 && !showingChats"
            type="button"
            class="val-new-btn"
            :aria-label="t('ui.assistant.newChatLabel')"
            :disabled="confirmingReset"
            @click="askReset"
          >
            <svg viewBox="0 0 24 24" class="size-5 shrink-0" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" /></svg>
            <span>{{ t('ui.assistant.newChat') }}</span>
          </button>
          <button
            v-if="!isMobile"
            type="button"
            class="val-icon-btn"
            :aria-label="maximized ? t('ui.assistant.restore') : t('ui.assistant.maximize')"
            :aria-pressed="maximized"
            @click="toggleMaximize"
          >
            <svg v-if="!maximized" viewBox="0 0 24 24" class="size-5" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            <svg v-else viewBox="0 0 24 24" class="size-5" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
          <button type="button" class="val-icon-btn" :aria-label="t('ui.assistant.collapse')" @click="hide">
            <svg viewBox="0 0 24 24" class="size-5" aria-hidden="true"><path d="M5 12h14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" /></svg>
          </button>
        </header>

        <!-- Past chats -->
        <div v-if="showingChats" class="min-h-0 flex-1 space-y-2 overflow-y-auto bg-gradient-to-b from-indigo-50/70 to-pink-50/60 px-4 py-4 dark:from-slate-800 dark:to-slate-800">
          <p class="px-1 text-sm font-semibold text-slate-600 dark:text-slate-300">{{ t('ui.assistant.pastChats') }}</p>
          <p v-if="loadingChats" class="px-1 text-sm">…</p>
          <p v-else-if="chats.length === 0" class="px-1 text-sm">{{ t('ui.assistant.noPastChats') }}</p>
          <div v-for="c in chats" v-else :key="c.id" class="flex items-stretch gap-2">
            <button type="button" class="val-chip min-w-0 flex-1 text-left" :aria-current="c.id === chatSessionId" @click="pickChat(c.id)">
              <span class="block truncate">{{ c.title.startsWith('(') ? t('ui.assistant.checkinChat') : c.title }}</span>
              <span class="block text-xs font-medium opacity-70">{{ formatDate(c.updatedAt.slice(0, 10)) }}</span>
            </button>
            <button type="button" class="val-chip shrink-0" @click="removeChat(c.id)">
              {{ deletingId === c.id ? t('ui.assistant.deleteChatConfirm') : t('ui.assistant.deleteChat') }}
            </button>
          </div>
        </div>

        <!-- Messages -->
        <div v-show="!showingChats" ref="logEl" class="min-h-0 flex-1 space-y-3 overflow-y-auto bg-gradient-to-b from-indigo-50/70 to-pink-50/60 px-4 py-4 dark:from-slate-800 dark:to-slate-800" aria-live="polite">
          <div v-if="log.length === 0" class="space-y-3">
            <div class="flex items-end gap-2">
              <span class="size-11 shrink-0"><ValMascot /></span>
              <p class="val-bubble-val">{{ prompt }}</p>
            </div>
            <p class="px-1 text-sm font-semibold text-slate-600 dark:text-slate-300">{{ t('ui.assistant.tryAsking') }}</p>
            <div class="flex flex-wrap gap-2">
              <button
                v-for="q in quickReplies"
                :key="q.label"
                type="button"
                class="val-chip"
                :disabled="sending"
                @click="send(q.text)"
              >
                {{ q.label }}
              </button>
            </div>
          </div>

          <template v-for="(m, i) in log" :key="i">
            <div v-if="m.role === 'user'" class="flex justify-end">
              <p class="val-bubble-user">{{ m.text }}</p>
            </div>
            <div v-else class="flex items-end gap-2">
              <span class="size-11 shrink-0"><ValMascot /></span>
              <p class="val-bubble-val">{{ m.text }}</p>
            </div>
          </template>

          <div v-if="sending" class="flex items-end gap-2">
            <span class="size-11 shrink-0"><ValMascot mood="thinking" /></span>
            <p class="val-bubble-val flex items-center gap-2 !text-sm !text-slate-600 dark:!text-slate-300">
              <span class="flex shrink-0 items-center gap-1" aria-hidden="true">
                <span class="inline-block size-2 rounded-full bg-indigo-500 motion-safe:animate-bounce" />
                <span class="inline-block size-2 rounded-full bg-indigo-500 motion-safe:animate-bounce [animation-delay:150ms]" />
                <span class="inline-block size-2 rounded-full bg-indigo-500 motion-safe:animate-bounce [animation-delay:300ms]" />
              </span>
              <Transition name="progress-fade" mode="out-in">
                <span :key="progressKey" aria-hidden="true">{{ t(progressKey) }}</span>
              </Transition>
              <span class="sr-only" role="status" aria-live="polite">{{ t(liveKey) }}</span>
            </p>
          </div>

          <div v-if="pendingItem" class="val-card">
            <p class="font-bold">{{ t(`ui.kind.${pendingItem.kind}`) }} · {{ pendingItem.subject }}</p>
            <p>{{ pendingItem.topicOrSection }} ({{ formatDate(pendingItem.date) }})</p>
            <p v-if="pendingItem.notes" class="whitespace-pre-line text-slate-700 dark:text-slate-300">📝 {{ pendingItem.notes }}</p>
            <div class="flex gap-2">
              <button class="btn btn-primary !min-h-11 flex-1" type="button" :disabled="confirmingItem" @click="confirmProposedItem">
                {{ t('ui.add.submit') }}
              </button>
              <button class="btn btn-soft !min-h-11 !px-3" type="button" @click="pendingItem = null; api.proposalRejected('add_item')">{{ t('ui.dismiss') }}</button>
            </div>
          </div>

          <div v-if="pendingSubjects" class="val-card">
            <p class="font-bold">{{ t('ui.assistant.updateSubjectsTitle') }}</p>
            <div class="flex flex-wrap gap-1.5">
              <span
                v-for="s in pendingSubjects"
                :key="s"
                class="rounded-full bg-white px-3 py-1 text-sm font-semibold text-indigo-900 ring-1 ring-indigo-200 dark:bg-slate-800 dark:text-indigo-200 dark:ring-indigo-700"
              >
                {{ s }}
              </span>
            </div>
            <div class="flex gap-2">
              <button class="btn btn-primary !min-h-11 flex-1" type="button" :disabled="confirmingSubjects" @click="confirmProposedSubjects">
                {{ t('ui.assistant.saveSubjects') }}
              </button>
              <button class="btn btn-soft !min-h-11 !px-3" type="button" @click="pendingSubjects = null; api.proposalRejected('update_subjects')">{{ t('ui.dismiss') }}</button>
            </div>
          </div>

          <div v-if="agendaCard" class="val-card">
            <AgendaOptions
              :options="agendaCard.options"
              :error="changesError"
              :busy="confirmingChanges"
              :disabled="sending"
              :dismiss-label="t('ui.dismiss')"
              @apply="applyOption"
              @dismiss="dismissAgendaCard"
            />
          </div>

          <div v-if="confirmingReset" class="val-card" role="group" aria-labelledby="val-reset-text" @keydown.esc.stop="cancelReset">
            <p id="val-reset-text" class="font-semibold">{{ t('ui.assistant.resetPrompt') }}</p>
            <div class="flex flex-wrap gap-2">
              <button ref="resetYesEl" class="btn btn-primary !min-h-11 flex-1" type="button" @click="doReset">{{ t('ui.assistant.resetYes') }}</button>
              <button class="btn btn-soft !min-h-11 flex-1" type="button" @click="cancelReset">{{ t('ui.assistant.resetNo') }}</button>
            </div>
          </div>

          <p v-if="comingSoon" class="rounded-2xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">{{ t('ui.assistant.soon') }}</p>
        </div>

        <!-- Composer -->
        <div v-show="!showingChats" class="space-y-2 border-t border-indigo-100 bg-white px-4 pb-4 pt-3 dark:border-slate-700 dark:bg-slate-800">
          <div v-if="log.length > 0" class="flex flex-wrap gap-2">
            <button class="val-chip" type="button" :disabled="sending" @click="openModal({ name: 'ExamManager', props: {} })">{{ t('ui.assistant.planExam') }}</button>
            <button class="val-chip" type="button" :disabled="sending" @click="send(t('ui.assistant.catchUpMsg'))">{{ t('ui.assistant.catchUp') }}</button>
            <button class="val-chip" type="button" :disabled="sending" @click="send(t('ui.assistant.tiredMsg'))">{{ t('ui.assistant.tired') }}</button>
          </div>
          <form class="flex items-end gap-2" @submit.prevent="send(input)">
            <textarea
              ref="inputEl"
              v-model="input"
              rows="2"
              class="min-h-[72px] flex-1 resize-none rounded-2xl border-2 border-indigo-200 bg-indigo-50/50 px-3 py-3 text-base leading-6 text-slate-900 placeholder:text-slate-500 focus-visible:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-400"
              :placeholder="t('ui.assistant.placeholder')"
              :aria-label="t('ui.assistant.placeholder')"
              :disabled="sending"
              @keydown="onInputKey"
            />
            <button
              type="submit"
              class="flex size-14 shrink-0 items-center justify-center rounded-full bg-indigo-700 text-white shadow-md transition hover:bg-indigo-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-50"
              :aria-label="t('ui.assistant.send')"
              :disabled="sending || !input.trim()"
            >
              <svg viewBox="0 0 24 24" class="size-6" aria-hidden="true"><path d="M3.4 20.4 21 12 3.4 3.6l.1 6.5L15 12 3.5 13.9z" fill="currentColor" /></svg>
            </button>
          </form>
        </div>
      </section>
    </Transition>

    <button
      v-if="!open"
      type="button"
      class="val-launcher fixed z-40 block size-20 rounded-full bg-slate-200 shadow-xl ring-4 ring-indigo-300 transition hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-indigo-600 sm:size-24 dark:bg-slate-700 dark:ring-indigo-400"
      :style="launcherStyle"
      :aria-label="unread ? t('ui.assistant.openUnread') : t('ui.assistant.open')"
      @click="open = true"
    >
      <span class="absolute inset-0 block"><ValMascot /></span>
      <span v-if="unread" class="absolute -right-0.5 -top-0.5 size-5 rounded-full border-2 border-white bg-rose-500 dark:border-slate-700" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.val-panel {
  box-shadow:
    0 2px 4px rgb(79 70 229 / 0.06),
    0 12px 24px -4px rgb(79 70 229 / 0.16),
    0 32px 64px -12px rgb(30 27 75 / 0.28);
  transform-origin: bottom right;
  transition: width 0.2s ease, height 0.2s ease, opacity 0.2s ease, transform 0.2s ease;
}
.val-panel.val-resizing {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.val-panel-enter-from,
.val-panel-leave-to {
  opacity: 0;
  transform: translateY(16px) scale(0.96);
}
.val-icon-btn {
  display: flex;
  height: 2.75rem;
  width: 2.75rem;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  background: rgb(255 255 255 / 0.6);
  color: inherit;
  transition: background 0.15s;
}
.val-new-btn {
  display: flex;
  min-height: 2.75rem;
  flex-shrink: 0;
  align-items: center;
  gap: 0.25rem;
  border-radius: 9999px;
  background: rgb(255 255 255 / 0.6);
  padding: 0 0.75rem 0 0.5rem;
  font-size: 0.875rem;
  font-weight: 700;
  color: inherit;
  transition: background 0.15s;
}
.val-new-btn:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.9);
  color: #1e1b4b;
}
.val-new-btn:disabled {
  opacity: 0.5;
}
.val-new-btn:focus-visible {
  outline: 2px solid #1d4ed8;
  outline-offset: 2px;
}
.val-icon-btn:hover {
  background: rgb(255 255 255 / 0.9);
  color: #1e1b4b;
}
.val-icon-btn:focus-visible {
  outline: 2px solid #1d4ed8;
  outline-offset: 2px;
}
.val-bubble-val,
.val-bubble-user {
  max-width: 85%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 0.625rem 1rem;
  font-size: 1rem;
  line-height: 1.5rem;
}
.val-bubble-val {
  border-radius: 1.25rem 1.25rem 1.25rem 0.375rem;
  background: #fff;
  color: #1e293b;
  box-shadow: 0 1px 3px rgb(79 70 229 / 0.15);
  border: 1px solid #dbeafe;
}
.val-bubble-user {
  border-radius: 1.25rem 1.25rem 0.375rem 1.25rem;
  background: #bfdbfe;
  color: #1e1b4b;
}
.val-chip {
  min-height: 2.75rem;
  border-radius: 9999px;
  border: 2px solid #bfdbfe;
  background: #eff6ff;
  padding: 0.25rem 1rem;
  font-size: 0.9375rem;
  font-weight: 600;
  color: #312e81;
  transition: background 0.15s, transform 0.15s;
}
.val-chip:hover:not(:disabled) {
  background: #dbeafe;
}
.val-chip:focus-visible {
  outline: 2px solid #1d4ed8;
  outline-offset: 2px;
}
.val-chip:disabled {
  opacity: 0.5;
}
.val-card {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  border-radius: 1.5rem;
  border: 2px solid #bfdbfe;
  background: #eff6ff;
  padding: 1rem;
  font-size: 0.9375rem;
  line-height: 1.4rem;
  color: #1e293b;
}
@media (prefers-reduced-motion: no-preference) {
  .val-launcher {
    animation: val-bob 3.2s ease-in-out infinite;
  }
}
@keyframes val-bob {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-4px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .val-panel,
  .val-panel-enter-active,
  .val-panel-leave-active {
    transition: none;
  }
}
.val-panel-enter-active,
.val-panel-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.progress-fade-enter-active,
.progress-fade-leave-active {
  transition: opacity 0.25s ease;
}
.progress-fade-enter-from,
.progress-fade-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .progress-fade-enter-active,
  .progress-fade-leave-active {
    transition: none;
  }
}
</style>
