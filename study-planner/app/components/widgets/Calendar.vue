<script setup lang="ts">
import type { EventDropArg, EventInput } from '@fullcalendar/core'
import nlLocale from '@fullcalendar/core/locales/nl'
import dayGridPlugin from '@fullcalendar/daygrid'
import interactionPlugin, { type DateClickArg } from '@fullcalendar/interaction'
import FullCalendar from '@fullcalendar/vue3'
import { colorForSubject } from '#shared/utils/palette'
import type { IsoDate } from '#shared/types/planner'
import { effectiveDayType, isRestDay } from '#shared/utils/rules'

const props = defineProps<{
  view?: 'week' | 'month'
  from?: string
  subject?: string
  examId?: number
  highlightTaskIds?: number[]
}>()

const { t, locale } = useI18n()
const { snapshot, home, today, moveItem, openTaskBook, dispatch, setDayTypeRange } = usePlanner()
const { formatDate } = useUiText()

// Vacation days: tap the button, tap the first and the last day, pick what kind of days they are.
const picking = ref(false)
const firstDay = ref<IsoDate | null>(null)
const lastDay = ref<IsoDate | null>(null)
const savingDays = ref(false)
const DAY_KINDS = [
  { type: 'vacation', label: 'ui.vacation.vacation', hint: 'ui.vacation.vacationHint' },
  { type: 'rest', label: 'ui.vacation.rest', hint: 'ui.vacation.restHint' },
  { type: 'normal', label: 'ui.vacation.normal', hint: 'ui.vacation.normalHint' }
] as const

function togglePicking() {
  picking.value = !picking.value
  firstDay.value = null
  lastDay.value = null
}

function pickDay(date: IsoDate) {
  if (date < today.value) return
  if (!firstDay.value || lastDay.value) {
    firstDay.value = date
    lastDay.value = null
  } else if (date < firstDay.value) {
    lastDay.value = firstDay.value
    firstDay.value = date
  } else lastDay.value = date
}

async function markDays(type: (typeof DAY_KINDS)[number]['type']) {
  if (!firstDay.value || !lastDay.value || savingDays.value) return
  savingDays.value = true
  const ok = await setDayTypeRange(firstDay.value, lastDay.value, type)
  savingDays.value = false
  if (ok) togglePicking()
}

const activeExamId = computed(() => props.examId)
const activeSubject = computed(() => (props.subject ?? '').trim().toLowerCase())
const hasScope = computed(() => activeExamId.value != null || activeSubject.value.length > 0)
const highlightSet = computed(() => new Set(props.highlightTaskIds ?? []))

const calendar = ref<{ getApi: () => { changeView: (v: string) => void; gotoDate: (d: string) => void } } | null>(null)
const isSmall = ref(false)

const events = computed<EventInput[]>(() => {
  const s = snapshot.value
  if (!s) return []
  const matchesItem = (i: { examId: number | null; subject: string }) => {
    if (!hasScope.value) return true
    if (activeExamId.value != null) return i.examId === activeExamId.value
    return i.subject.trim().toLowerCase() === activeSubject.value
  }
  const matchesExam = (e: { id: number; subject: string }) => {
    if (!hasScope.value) return true
    if (activeExamId.value != null) return e.id === activeExamId.value
    return e.subject.trim().toLowerCase() === activeSubject.value
  }
  const items = s.items
    .filter((i) => i.status !== 'spillover')
    .map((i) => {
      const color = s.exams.find((e) => e.id === i.examId)?.color ?? colorForSubject(i.subject)
      const dimmed = hasScope.value && !matchesItem(i)
      return {
        id: `item-${i.id}`,
        title: `${i.subject}: ${i.topicOrSection}`,
        start: i.scheduledDate,
        allDay: true,
        backgroundColor: color,
        borderColor: color,
        editable: i.kind !== 'revision' && i.status === 'pending',
        classNames: [
          i.status === 'done' ? 'opacity-50 line-through' : '',
          dimmed ? 'opacity-25' : '',
          highlightSet.value.has(i.id) ? 'ring-2 ring-indigo-500 ring-offset-1 font-bold' : '',
          i.kind === 'revision' || i.status === 'done' ? 'not-draggable' : ''
        ],
        extendedProps: { itemId: i.id }
      } satisfies EventInput
    })
  const exams = s.exams.map((e) => {
    const dimmed = hasScope.value && !matchesExam(e)
    return {
      id: `exam-${e.id}`,
      title: `📝 ${e.subject}: ${e.title}`,
      start: e.examDate,
      allDay: true,
      backgroundColor: e.color,
      borderColor: '#e11d48',
      editable: false,
      classNames: ['font-bold', 'not-draggable', dimmed ? 'opacity-25' : '']
    } satisfies EventInput
  })
  return [...exams, ...items]
})

function dayClasses(date: string): string[] {
  const s = snapshot.value
  if (!s) return []
  const out: string[] = []
  const dt = effectiveDayType(date, s.overrides)
  if (dt === 'vacation') out.push('day-vacation')
  else if (dt === 'weekend' || isRestDay(date, s.overrides)) out.push('day-off')
  if (s.exams.some((e) => e.examDate === date)) out.push('is-exam')
  if (picking.value) {
    if (firstDay.value && date >= firstDay.value && date <= (lastDay.value ?? firstDay.value)) out.push('is-picked')
  } else if (home.value?.focusDate === date) out.push('is-focus')
  return out
}

async function onDrop(info: EventDropArg) {
  const s = snapshot.value
  const item = s?.items.find((i) => i.id === info.event.extendedProps.itemId)
  const date = info.event.startStr.slice(0, 10)
  if (!s || !item) return info.revert()
  // The planner saves it, or asks first when there is something to decide. Cancelled or failed: snap back.
  if (!(await moveItem(item, date))) info.revert()
}

// A new function per computation: FullCalendar only re-runs the day shading when the callback changes.
const dayCellClassNames = computed(() => {
  // Read inside dayClasses (called later by FullCalendar), so track them here.
  void [home.value?.focusDate, picking.value, firstDay.value, lastDay.value]
  void JSON.stringify(snapshot.value?.overrides)
  return (arg: { date: Date }) => dayClasses(`${arg.date.getFullYear()}-${String(arg.date.getMonth() + 1).padStart(2, '0')}-${String(arg.date.getDate()).padStart(2, '0')}`)
})

const fcView = computed(() => {
  if (props.view === 'week') return 'dayGridWeek'
  if (props.view === 'month') return isSmall.value ? 'dayGridWeek' : 'dayGridMonth'
  return isSmall.value ? 'dayGridWeek' : 'dayGridMonth'
})

const options = computed(() => ({
  plugins: [dayGridPlugin, interactionPlugin],
  initialView: fcView.value,
  ...(props.from ? { initialDate: props.from } : {}),
  locales: [nlLocale],
  locale: locale.value,
  firstDay: 1,
  height: 'auto',
  fixedWeekCount: false,
  headerToolbar: { left: 'prev,next today', center: 'title', right: '' },
  events: events.value,
  editable: !picking.value,
  dayMaxEvents: 3,
  eventDurationEditable: false,
  dayCellClassNames: dayCellClassNames.value,
  dateClick: (info: DateClickArg) => {
    const date = info.dateStr.slice(0, 10)
    if (picking.value) pickDay(date)
    else dispatch({ type: 'date_selected', date })
  },
  eventClick: (info: { event: { startStr: string; extendedProps: Record<string, unknown> } }) => {
    if (picking.value) return pickDay(info.event.startStr.slice(0, 10))
    const itemId = info.event.extendedProps?.itemId
    if (typeof itemId === 'number') openTaskBook(itemId, 'day')
  },
  eventDrop: onDrop
}))

watch(fcView, (v) => calendar.value?.getApi().changeView(v))
watch(
  () => props.from,
  (d) => {
    if (d) calendar.value?.getApi().gotoDate(d)
  }
)

onMounted(() => {
  const mq = window.matchMedia('(max-width: 767px)')
  const update = () => {
    isSmall.value = mq.matches
  }
  isSmall.value = mq.matches
  mq.addEventListener('change', update)
  onBeforeUnmount(() => mq.removeEventListener('change', update))
})
</script>

<template>
  <section class="card space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
        <span class="inline-flex items-center gap-1"><span class="size-3 rounded bg-amber-400/50" />{{ t('ui.dayType.vacation') }}</span>
        <span class="inline-flex items-center gap-1"><span class="size-3 rounded bg-slate-400/35" />{{ t('ui.dayType.weekend') }}</span>
        <span class="inline-flex items-center gap-1"><span class="size-3 rounded bg-rose-400/40" />{{ t('ui.dayType.rest') }}</span>
      </div>
      <button type="button" class="btn !min-h-11 !px-4 text-sm" :class="picking ? 'btn-soft' : 'btn-primary'" @click="togglePicking">
        {{ picking ? t('ui.cancel') : t('ui.vacation.button') }}
      </button>
    </div>

    <div v-if="picking" class="sticky top-20 z-20 space-y-3 rounded-2xl bg-indigo-50 p-4 shadow-lg dark:bg-indigo-950" aria-live="polite">
      <p class="text-center text-lg font-bold">
        <template v-if="firstDay && lastDay">{{ t('ui.vacation.whatKind', { from: formatDate(firstDay), to: formatDate(lastDay) }) }}</template>
        <template v-else>👇 {{ firstDay ? t('ui.vacation.pickLast') : t('ui.vacation.pickFirst') }}</template>
      </p>
      <div v-if="firstDay && lastDay" class="grid gap-2 sm:grid-cols-3">
        <button
          v-for="k in DAY_KINDS"
          :key="k.type"
          type="button"
          class="min-h-16 rounded-2xl border-2 border-indigo-200 bg-white px-3 py-2 text-center transition hover:border-indigo-500 disabled:opacity-50 dark:border-indigo-800 dark:bg-slate-800"
          :disabled="savingDays"
          @click="markDays(k.type)"
        >
          <span class="block font-bold">{{ t(k.label) }}</span>
          <span class="block text-xs text-slate-500 dark:text-slate-400">{{ t(k.hint) }}</span>
        </button>
      </div>
    </div>

    <ClientOnly>
      <FullCalendar ref="calendar" :options="options" />
      <template #fallback><div class="h-72 animate-pulse rounded-2xl bg-slate-100 dark:bg-slate-700" /></template>
    </ClientOnly>
  </section>
</template>
