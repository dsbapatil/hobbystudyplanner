<script setup lang="ts">
import type { EventDropArg, EventInput } from '@fullcalendar/core'
import nlLocale from '@fullcalendar/core/locales/nl'
import dayGridPlugin from '@fullcalendar/daygrid'
import interactionPlugin, { type DateClickArg } from '@fullcalendar/interaction'
import FullCalendar from '@fullcalendar/vue3'
import { colorForSubject } from '#shared/utils/palette'
import { checkPlacement, effectiveDayType, isRestDay } from '#shared/utils/rules'

const props = defineProps<{
  focusExamId?: number
  focusSubject?: string
}>()

const { t, locale } = useI18n()
const { snapshot, surface, today, moveItem, setDayTypeRange, setDayCapacityRange, openTaskBook, notify, dispatch } = usePlanner()
const { tt, errorText } = useUiText()

const activeExamId = computed(() => props.focusExamId ?? surface.value?.scope?.examId)
const activeSubject = computed(() => (props.focusSubject ?? surface.value?.scope?.subject ?? '').trim().toLowerCase())
const hasScope = computed(() => activeExamId.value != null || activeSubject.value.length > 0)

const calendar = ref<{ getApi: () => { changeView: (v: string) => void } } | null>(null)
const isSmall = ref(false)
const showVacation = ref(false)
const vacationRange = reactive({ start: '', end: '' })
const savingRange = ref(false)
const customType = ref<'' | 'school' | 'weekend' | 'vacation'>('')
const customSlots = ref<number | null>(null)

watch(showVacation, (open) => {
  if (open) {
    const base = surface.value?.focusDate || today.value
    vacationRange.start = base
    vacationRange.end = base
  }
})

async function applyRange(dayType: 'vacation' | 'school') {
  if (!vacationRange.start || !vacationRange.end || vacationRange.end < vacationRange.start) return
  savingRange.value = true
  const ok = await setDayTypeRange(vacationRange.start, vacationRange.end, dayType)
  savingRange.value = false
  if (ok) showVacation.value = false
}

async function applyRestRange() {
  if (!vacationRange.start || !vacationRange.end || vacationRange.end < vacationRange.start) return
  savingRange.value = true
  const ok = await setDayCapacityRange(vacationRange.start, vacationRange.end, 0)
  savingRange.value = false
  if (ok) showVacation.value = false
}

const customValid = computed(
  () => !!vacationRange.start && !!vacationRange.end && vacationRange.end >= vacationRange.start && (customType.value !== '' || typeof customSlots.value === 'number')
)

async function applyCustom() {
  if (!customValid.value) return
  savingRange.value = true
  const slots = typeof customSlots.value === 'number' ? Math.min(20, Math.max(0, Math.round(customSlots.value))) : null
  const type = customType.value || undefined
  const ok =
    slots != null
      ? await setDayCapacityRange(vacationRange.start, vacationRange.end, slots, type)
      : await setDayTypeRange(vacationRange.start, vacationRange.end, type!)
  savingRange.value = false
  if (ok) showVacation.value = false
}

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
        editable: i.category !== 'homework' && i.status === 'pending',
        classNames: [
          i.status === 'done' ? 'opacity-50 line-through' : '',
          dimmed ? 'opacity-25' : '',
          i.category === 'homework' || i.status === 'done' ? 'not-draggable' : ''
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
  if (surface.value?.focusDate === date) out.push('is-focus')
  return out
}

async function onDrop(info: EventDropArg) {
  const s = snapshot.value
  const item = s?.items.find((i) => i.id === info.event.extendedProps.itemId)
  const date = info.event.startStr.slice(0, 10)
  if (!s || !item) return info.revert()
  const check = checkPlacement({ category: item.category, examId: item.examId, itemId: item.id }, date, s)
  if (!check.ok) {
    info.revert()
    if (check.error === 'day_full') dispatch({ source: 'app', type: 'day_full', date })
    notify(tt(check.message) || errorText(check.error ?? 'not_allowed'))
    return
  }
  // The planner toasts server errors; we only need to snap back.
  if (!(await moveItem(item, date))) info.revert()
}

const options = computed(() => ({
  // Re-render day shading when focus or day types change (read inside callbacks, so track them here).
  _shade: `${surface.value?.focusDate}|${JSON.stringify(snapshot.value?.overrides)}`,
  plugins: [dayGridPlugin, interactionPlugin],
  initialView: isSmall.value ? 'dayGridWeek' : 'dayGridMonth',
  locales: [nlLocale],
  locale: locale.value,
  firstDay: 1,
  height: 'auto',
  fixedWeekCount: false,
  headerToolbar: { left: 'prev,next today', center: 'title', right: '' },
  events: events.value,
  editable: true,
  dayMaxEvents: 3,
  eventDurationEditable: false,
  dayCellClassNames: (arg: { date: Date }) => dayClasses(`${arg.date.getFullYear()}-${String(arg.date.getMonth() + 1).padStart(2, '0')}-${String(arg.date.getDate()).padStart(2, '0')}`),
  dateClick: (info: DateClickArg) => dispatch({ source: 'human', type: 'date_selected', date: info.dateStr.slice(0, 10) }),
  eventClick: (info: { event: { extendedProps: Record<string, unknown> } }) => {
    const itemId = info.event.extendedProps?.itemId
    if (typeof itemId === 'number') openTaskBook(itemId, 'day')
  },
  eventDrop: onDrop
}))

onMounted(() => {
  const mq = window.matchMedia('(max-width: 767px)')
  const update = () => {
    isSmall.value = mq.matches
    calendar.value?.getApi().changeView(mq.matches ? 'dayGridWeek' : 'dayGridMonth')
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
      </div>
      <button class="btn btn-soft !min-h-11 !px-3 text-xs" @click="showVacation = !showVacation">
        {{ showVacation ? t('ui.cancel') : t('ui.vacation.button') }}
      </button>
    </div>

    <div v-if="showVacation" class="space-y-2 rounded-2xl bg-slate-50 p-3 dark:bg-slate-900/50">
      <div class="grid gap-2 sm:grid-cols-2">
        <label class="text-xs font-semibold">
          {{ t('ui.vacation.from') }}
          <input v-model="vacationRange.start" type="date" class="input mt-1" />
        </label>
        <label class="text-xs font-semibold">
          {{ t('ui.vacation.to') }}
          <input v-model="vacationRange.end" type="date" class="input mt-1" :min="vacationRange.start" />
        </label>
      </div>
      <div class="flex flex-wrap gap-2">
        <button
          class="btn btn-primary flex-1"
          type="button"
          :disabled="savingRange || !vacationRange.start || !vacationRange.end || vacationRange.end < vacationRange.start"
          @click="applyRange('vacation')"
        >
          {{ t('ui.vacation.markVacation') }}
        </button>
        <button
          class="btn btn-soft flex-1"
          type="button"
          :disabled="savingRange || !vacationRange.start || !vacationRange.end || vacationRange.end < vacationRange.start"
          @click="applyRestRange()"
        >
          {{ t('ui.vacation.markRest') }}
        </button>
        <button
          class="btn btn-soft flex-1"
          type="button"
          :disabled="savingRange || !vacationRange.start || !vacationRange.end || vacationRange.end < vacationRange.start"
          @click="applyRange('school')"
        >
          {{ t('ui.vacation.markSchool') }}
        </button>
      </div>
      <div class="grid gap-2 border-t border-slate-200 pt-2 sm:grid-cols-3 dark:border-slate-700">
        <label class="text-xs font-semibold">
          {{ t('ui.vacation.dayType') }}
          <select v-model="customType" class="input mt-1">
            <option value="">{{ t('ui.vacation.keepType') }}</option>
            <option value="school">{{ t('ui.dayType.school') }}</option>
            <option value="weekend">{{ t('ui.dayType.weekend') }}</option>
            <option value="vacation">{{ t('ui.dayType.vacation') }}</option>
          </select>
        </label>
        <label class="text-xs font-semibold">
          {{ t('ui.vacation.blocks') }}
          <input v-model.number="customSlots" type="number" min="0" max="20" step="1" class="input mt-1" :placeholder="t('ui.vacation.keepBlocks')" />
        </label>
        <button class="btn btn-primary self-end" type="button" :disabled="savingRange || !customValid" @click="applyCustom">{{ t('ui.vacation.apply') }}</button>
      </div>
    </div>

    <ClientOnly>
      <FullCalendar ref="calendar" :options="options" />
      <template #fallback><div class="h-72 animate-pulse rounded-2xl bg-slate-100 dark:bg-slate-700" /></template>
    </ClientOnly>
  </section>
</template>
