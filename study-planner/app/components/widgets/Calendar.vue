<script setup lang="ts">
import type { CalendarApi, EventDropArg, EventInput } from '@fullcalendar/core'
import nlLocale from '@fullcalendar/core/locales/nl'
import dayGridPlugin from '@fullcalendar/daygrid'
import interactionPlugin, { type DateClickArg } from '@fullcalendar/interaction'
import FullCalendar from '@fullcalendar/vue3'
import { addDays } from '#shared/utils/dates'
import { languageCode } from '#shared/utils/languages'
import { colorForSubject } from '#shared/utils/palette'
import type { IsoDate, StudyItem, TaskKind } from '#shared/types/planner'
import { effectiveDayType, isRestDay } from '#shared/utils/rules'

const props = defineProps<{
  view?: 'week' | 'month'
  from?: string
  subject?: string
  examId?: number
  highlightTaskIds?: number[]
  /** Calendar page only: on a wide screen, fill the height the parent gives. */
  fill?: boolean
}>()

const { t, locale } = useI18n()
const { snapshot, home, today, moveItem, openTaskBook, dispatch, setDayTypeRange, onOpenTarget } = usePlanner()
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

const calendar = ref<{ getApi: () => CalendarApi } | null>(null)
const title = ref('')
/** The month or week on screen, so Levi knows which days the student is looking at. */
const shownDays = ref<{ from?: IsoDate; to?: IsoDate }>({})
const isSmall = ref(false)
const isWide = ref(false)
const fillsHeight = computed(() => props.fill === true && isWide.value)

const KIND_ICONS: Record<TaskKind, string> = { homework: '✏️', vocab: '💬', exam_prep: '📖', revision: '🔁' }
const KIND_ORDER: Record<TaskKind, number> = { exam_prep: 1, revision: 2, homework: 3, vocab: 4 }

function matchesItem(i: { examId: number | null; subject: string }) {
  if (!hasScope.value) return true
  if (activeExamId.value != null) return i.examId === activeExamId.value
  return i.subject.trim().toLowerCase() === activeSubject.value
}

function colorOf(i: StudyItem) {
  return snapshot.value?.exams.find((e) => e.id === i.examId)?.color ?? colorForSubject(i.subject)
}

/** Unfinished exam prep can still go to another day; missed homework stays on its own day. */
function canDrag(i: StudyItem) {
  return i.kind !== 'revision' && (i.status === 'pending' || (i.status === 'spillover' && i.kind === 'exam_prep'))
}

function isoOf(d: Date): IsoDate {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Vocab is a short daily habit, not a task to plan: a small language badge next to the day number. */
const vocabByDay = computed(() => {
  const days = new Map<IsoDate, { id: number; code: string; label: string; done: boolean; dimmed: boolean; highlighted: boolean }[]>()
  for (const i of snapshot.value?.items ?? []) {
    if (i.kind !== 'vocab') continue
    const language = i.language?.trim() || i.subject
    const badge = {
      id: i.id,
      code: languageCode(language),
      label: `${t('ui.kind.vocab')}: ${language}${i.status === 'spillover' ? `, ${t('ui.checklist.notFinished').toLowerCase()}` : ''}`,
      done: i.status === 'done',
      dimmed: !matchesItem(i) || i.status === 'spillover',
      highlighted: highlightSet.value.has(i.id)
    }
    days.set(i.scheduledDate, [...(days.get(i.scheduledDate) ?? []), badge])
  }
  return days
})

/** 🏖 or 😴 in the day itself, so no colour legend is needed. */
function dayOffMark(date: IsoDate): { icon: string; label: string } | null {
  const s = snapshot.value
  if (!s) return null
  if (isRestDay(date, s.overrides)) return { icon: '😴', label: t('ui.dayType.rest') }
  if (effectiveDayType(date, s.overrides) === 'vacation') return { icon: '🏖', label: t('ui.dayType.vacation') }
  return null
}

const events = computed<EventInput[]>(() => {
  const s = snapshot.value
  if (!s) return []
  const matchesExam = (e: { id: number; subject: string }) => {
    if (!hasScope.value) return true
    if (activeExamId.value != null) return e.id === activeExamId.value
    return e.subject.trim().toLowerCase() === activeSubject.value
  }
  // Homework stays in the day's task list, not in the calendar (unless a screen points at it).
  const items = s.items
    .filter((i) => i.kind !== 'vocab' && (i.kind !== 'homework' || highlightSet.value.has(i.id)))
    .map((i) => {
      return {
        id: `item-${i.id}`,
        title: `${i.subject}: ${i.topicOrSection}`,
        start: i.scheduledDate,
        allDay: true,
        editable: canDrag(i),
        classNames: [
          !matchesItem(i) ? 'opacity-25' : '',
          highlightSet.value.has(i.id) ? 'ring-2 ring-indigo-500 ring-offset-1' : '',
          canDrag(i) ? '' : 'not-draggable'
        ],
        extendedProps: {
          itemId: i.id,
          order: KIND_ORDER[i.kind] + (i.status === 'done' ? 10 : 0),
          icon: i.status === 'done' ? '✅' : i.status === 'spillover' ? '⏳' : KIND_ICONS[i.kind],
          subject: i.subject,
          topic: i.topicOrSection,
          color: colorOf(i),
          done: i.status === 'done'
        }
      } satisfies EventInput
    })
  const exams = s.exams.map((e) => {
    const dimmed = hasScope.value && !matchesExam(e)
    return {
      id: `exam-${e.id}`,
      title: `${e.subject}: ${e.title}`,
      start: e.examDate,
      allDay: true,
      editable: false,
      classNames: ['not-draggable', dimmed ? 'opacity-25' : ''],
      extendedProps: { order: 0, icon: '🎯', subject: e.subject, topic: e.title, color: '#e11d48', exam: true }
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
  return (arg: { date: Date }) => dayClasses(isoOf(arg.date))
})

/** Calendar page only: the student switches between month and week. */
const pickedView = ref<'month' | 'week'>('month')
/** Where the calendar starts when Levi opened the page on certain dates. */
let startDate = props.from
if (props.fill) {
  onOpenTarget('calendar', ({ date, view }) => {
    pickedView.value = view
    startDate = date
    // Already on the page: switch the view first, then go to the date.
    void nextTick(() => calendar.value?.getApi().gotoDate(date))
  })
}

const fcView = computed(() => {
  if (props.fill) return isSmall.value || pickedView.value === 'week' ? 'dayGridWeek' : 'dayGridMonth'
  if (props.view === 'week') return 'dayGridWeek'
  if (props.view === 'month') return isSmall.value ? 'dayGridWeek' : 'dayGridMonth'
  return isSmall.value ? 'dayGridWeek' : 'dayGridMonth'
})

const options = computed(() => ({
  plugins: [dayGridPlugin, interactionPlugin],
  initialView: fcView.value,
  ...(startDate ? { initialDate: startDate } : {}),
  locales: [nlLocale],
  locale: locale.value,
  firstDay: 1,
  height: fillsHeight.value ? '100%' : 'auto',
  expandRows: fillsHeight.value,
  fixedWeekCount: false,
  headerToolbar: false as const,
  datesSet: (arg: { view: { title: string; currentStart: Date; currentEnd: Date } }) => {
    title.value = arg.view.title
    shownDays.value = { from: isoOf(arg.view.currentStart), to: addDays(isoOf(arg.view.currentEnd), -1) }
  },
  events: events.value,
  editable: !picking.value,
  ...(fcView.value === 'dayGridWeek' ? { dayHeaderFormat: { weekday: 'short' as const, day: 'numeric' as const } } : {}),
  ...(isSmall.value
    ? { moreLinkContent: (arg: { num: number }) => `+${arg.num}` }
    : {}),
  eventOrder: 'order,title',
  eventBackgroundColor: 'transparent',
  eventBorderColor: 'transparent',
  // With a fixed height, show as many tasks as fit in the day.
  dayMaxEvents: fillsHeight.value ? true : 3,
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

watch(locale, async () => {
  await nextTick()
  title.value = calendar.value?.getApi().view.title ?? title.value
})
watch(fcView, (v) => {
  const api = calendar.value?.getApi()
  if (!api) return
  // From a month to one of its weeks: the week of the picked day or of today when this month has it, else the first week.
  const { currentStart, currentEnd } = api.view
  const inView = [home.value?.focusDate, today.value].find((d) => d && d >= isoOf(currentStart) && d < isoOf(currentEnd))
  if (v === 'dayGridWeek' && inView) api.changeView(v, inView)
  else api.changeView(v)
})
watch(
  () => props.from,
  (d) => {
    if (d) calendar.value?.getApi().gotoDate(d)
  }
)

onMounted(() => {
  const small = window.matchMedia('(max-width: 767px)')
  const wide = window.matchMedia('(min-width: 1024px)')
  const update = () => {
    isSmall.value = small.matches
    isWide.value = wide.matches
  }
  update()
  small.addEventListener('change', update)
  wide.addEventListener('change', update)
  onBeforeUnmount(() => {
    small.removeEventListener('change', update)
    wide.removeEventListener('change', update)
  })
})
</script>

<template>
  <section class="card flex flex-col gap-3" v-bind="uiWidget('Calendar', { ...shownDays, date: home?.focusDate, subject, examId })" :class="fill ? '!p-3 sm:!p-4 lg:h-full' : ''">
    <div class="flex flex-wrap items-center gap-2">
      <button type="button" class="btn btn-soft !px-3 !text-2xl xl:!px-4" :aria-label="t('ui.calendar.previous')" @click="calendar?.getApi().prev()">‹</button>
      <button type="button" class="btn btn-soft !px-3 !text-2xl xl:!px-4" :aria-label="t('ui.calendar.next')" @click="calendar?.getApi().next()">›</button>
      <button type="button" class="btn btn-soft !px-3 xl:!px-4" @click="calendar?.getApi().gotoDate(today)">{{ t('ui.calendar.today') }}</button>
      <h2 class="order-last w-full text-lg font-extrabold first-letter:uppercase sm:order-none sm:ml-1 sm:w-auto xl:ml-2 xl:text-xl" aria-live="polite">{{ title }}</h2>
      <div v-if="fill && !isSmall" class="ml-auto flex rounded-2xl bg-slate-100 p-1 dark:bg-slate-700" role="group" :aria-label="t('ui.calendar.view')">
        <button
          v-for="v in (['month', 'week'] as const)"
          :key="v"
          type="button"
          class="min-h-9 rounded-xl px-3 text-sm font-semibold xl:px-4"
          :class="pickedView === v ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'"
          :aria-pressed="pickedView === v"
          @click="pickedView = v"
        >
          {{ t(`ui.calendar.${v}`) }}
        </button>
      </div>
      <button type="button" class="btn !px-3 xl:!px-4" :class="[picking ? 'btn-soft' : 'btn-primary', fill && !isSmall ? '' : 'ml-auto']" @click="togglePicking">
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
      <div :class="fill ? 'cal-fill lg:min-h-0 lg:flex-1' : ''">
        <FullCalendar ref="calendar" :options="options">
          <template #dayCellContent="arg">
            <span class="day-num">{{ arg.dayNumberText }}</span>
            <span class="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1">
              <span
                v-for="b in vocabByDay.get(isoOf(arg.date))"
                :key="b.id"
                class="vocab-badge"
                :class="{ 'is-done': b.done, 'opacity-25': b.dimmed, 'ring-2 ring-indigo-500': b.highlighted }"
                :title="b.label"
              >
                <span aria-hidden="true">{{ b.done ? '✓' : '' }}{{ b.code }}</span>
                <span class="sr-only">{{ b.label }}</span>
              </span>
            </span>
            <span v-if="dayOffMark(isoOf(arg.date))" role="img" :aria-label="dayOffMark(isoOf(arg.date))!.label" :title="dayOffMark(isoOf(arg.date))!.label">{{ dayOffMark(isoOf(arg.date))!.icon }}</span>
          </template>
          <template #eventContent="arg">
            <div
              class="task-chip"
              :class="{ 'is-done': arg.event.extendedProps.done, 'is-exam-chip': arg.event.extendedProps.exam }"
              :style="{ '--chip': arg.event.extendedProps.color }"
              :title="arg.event.title"
            >
              <span class="task-chip-subject"><span class="task-chip-icon mr-1">{{ arg.event.extendedProps.icon }}</span>{{ arg.event.extendedProps.subject }}</span>
              <span class="task-chip-topic">{{ arg.event.extendedProps.topic }}</span>
            </div>
          </template>
        </FullCalendar>
      </div>
      <template #fallback><div class="h-72 animate-pulse rounded-2xl bg-slate-100 dark:bg-slate-700" /></template>
    </ClientOnly>
  </section>
</template>
