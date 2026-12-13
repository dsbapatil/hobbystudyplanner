<script setup lang="ts">
import { addDays, weekday } from '#shared/utils/dates'
import { dayInfo } from '#shared/utils/rules'
import { DEFAULT_ITEM_MINUTES, dayBudgetMinutes, dayLoadMinutes } from '#shared/utils/workload'

// Compact read-only month grid for the exam wizard: where do the draft topics fall?
const props = defineProps<{
  examDate: string
  /** date -> new topics (with estimated minutes) planned on that date */
  topicsByDate: Record<string, Array<{ name: string; minutes: number }>>
  color?: string
}>()

const { t, locale } = useI18n()
const { snapshot, today } = usePlanner()

const dot = computed(() => props.color || '#6366f1')
const startMonth = computed(() => (today.value || props.examDate).slice(0, 7))
const endMonth = computed(() => props.examDate.slice(0, 7))
const month = ref(startMonth.value)
const selected = defineModel<string | null>('selected', { default: null })

function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number]
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return d.toISOString().slice(0, 7)
}

const canPrev = computed(() => month.value > startMonth.value)
const canNext = computed(() => month.value < endMonth.value)
watch([startMonth, endMonth], () => {
  if (month.value < startMonth.value) month.value = startMonth.value
  if (month.value > endMonth.value) month.value = endMonth.value
})

const fmt = computed(() => new Intl.DateTimeFormat(locale.value, { month: 'long', year: 'numeric', timeZone: 'UTC' }))
const monthLabel = computed(() => fmt.value.format(new Date(`${month.value}-01T00:00:00Z`)))
const weekdayLabels = computed(() => {
  const f = new Intl.DateTimeFormat(locale.value, { weekday: 'narrow', timeZone: 'UTC' })
  // 2024-01-01 is a Monday
  return Array.from({ length: 7 }, (_, i) => f.format(new Date(Date.UTC(2024, 0, 1 + i))))
})

/** Day cells of the month, Monday first; null = padding. */
const cells = computed<(string | null)[]>(() => {
  const first = `${month.value}-01`
  const lead = (weekday(first) + 6) % 7
  const out: (string | null)[] = Array(lead).fill(null)
  for (let d = first; d.slice(0, 7) === month.value; d = addDays(d, 1)) out.push(d)
  return out
})

/** Days exam prep can't go: past, exam day or later, or no free capacity (same as distributeTopics). */
function blocked(date: string): boolean {
  const s = snapshot.value
  if (date < today.value || date >= props.examDate) return true
  if (!s) return false
  return dayInfo(date, s).free === 0
}

// Jump to the month of a newly selected day (e.g. picked from a topic row).
watch(selected, (d) => {
  if (d && d.slice(0, 7) >= startMonth.value && d.slice(0, 7) <= endMonth.value) month.value = d.slice(0, 7)
})

function existingOn(date: string) {
  return (snapshot.value?.items ?? []).filter((i) => i.scheduledDate === date && i.status === 'pending')
}
function newMinutes(date: string): number {
  return (props.topicsByDate[date] ?? []).reduce((a, x) => a + x.minutes, 0)
}
function budgetOf(date: string): number {
  return snapshot.value ? dayBudgetMinutes(date, snapshot.value) : 120
}
function loadOf(date: string): number {
  return (snapshot.value ? dayLoadMinutes(date, snapshot.value) : 0) + newMinutes(date)
}
/** Fill bar: green = light, amber = near the budget, rose = over. */
function loadLevel(date: string): 'none' | 'light' | 'near' | 'over' {
  const l = loadOf(date)
  if (l === 0) return 'none'
  if (l > budgetOf(date)) return 'over'
  return l >= budgetOf(date) * 0.75 ? 'near' : 'light'
}
const LEVEL_BG = { none: '', light: 'bg-emerald-500', near: 'bg-amber-500', over: 'bg-rose-500' } as const

const selectedTopics = computed(() => (selected.value ? (props.topicsByDate[selected.value] ?? []) : []))
const selectedExisting = computed(() => {
  if (!selected.value) return []
  const by = new Map<string, number>()
  for (const i of existingOn(selected.value)) by.set(i.subject, (by.get(i.subject) ?? 0) + (i.estMinutes ?? DEFAULT_ITEM_MINUTES))
  return [...by].map(([subject, minutes]) => ({ subject, minutes }))
})
const selectedExistingTotal = computed(() => selectedExisting.value.reduce((a, x) => a + x.minutes, 0))
const selectedTotal = computed(() => (selected.value ? loadOf(selected.value) : 0))
const selectedLabel = computed(() =>
  selected.value
    ? new Intl.DateTimeFormat(locale.value, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${selected.value}T00:00:00Z`))
    : ''
)
</script>

<template>
  <div class="space-y-2 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/40">
    <div class="flex items-center justify-between gap-2">
      <button class="btn btn-soft !min-h-11 !min-w-11 !px-3" type="button" :disabled="!canPrev" :aria-label="t('ui.draft.prevMonth')" @click="month = shiftMonth(month, -1)">‹</button>
      <span class="text-sm font-bold capitalize">{{ monthLabel }}</span>
      <button class="btn btn-soft !min-h-11 !min-w-11 !px-3" type="button" :disabled="!canNext" :aria-label="t('ui.draft.nextMonth')" @click="month = shiftMonth(month, 1)">›</button>
    </div>

    <div class="grid grid-cols-7 gap-1 text-center text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
      <span v-for="(w, i) in weekdayLabels" :key="i">{{ w }}</span>
    </div>
    <div class="grid grid-cols-7 gap-1">
      <template v-for="(date, i) in cells" :key="date ?? `pad-${i}`">
        <span v-if="!date" />
        <button
          v-else
          type="button"
          class="relative flex min-h-11 flex-col items-center justify-center rounded-xl text-xs font-semibold transition"
          :class="[
            date === examDate ? 'bg-rose-100 text-rose-700 ring-2 ring-rose-500 dark:bg-rose-900/40 dark:text-rose-200' : '',
            date !== examDate && blocked(date) ? 'bg-slate-100/60 text-slate-400 dark:bg-slate-800/40 dark:text-slate-600' : '',
            date !== examDate && !blocked(date) ? 'bg-white dark:bg-slate-800' : '',
            selected === date ? 'outline outline-2 outline-indigo-500' : ''
          ]"
          :aria-label="date"
          @click="selected = selected === date ? null : date"
        >
          <span>{{ Number(date.slice(8)) }}</span>
          <span
            v-if="date !== examDate && !blocked(date) && loadLevel(date) !== 'none'"
            class="absolute inset-x-1 bottom-0.5 h-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700"
            aria-hidden="true"
          >
            <span class="block h-full rounded-full" :class="LEVEL_BG[loadLevel(date)]" :style="{ width: `${Math.min(100, (loadOf(date) / (budgetOf(date) || 1)) * 100)}%` }" />
          </span>
          <span v-if="date === examDate" class="absolute -right-0.5 -top-0.5 text-[10px]" aria-hidden="true">🚩</span>
          <span
            v-else-if="topicsByDate[date]?.length"
            class="mt-0.5 inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold leading-4 text-white"
            :style="{ backgroundColor: dot }"
          >{{ topicsByDate[date]!.length }}</span>
        </button>
      </template>
    </div>

    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300" aria-label="legend">
      <span class="inline-flex items-center gap-1"><span class="size-2 rounded-full bg-emerald-500" />{{ t('ui.draft.loadLight') }}</span>
      <span class="inline-flex items-center gap-1"><span class="size-2 rounded-full bg-amber-500" />{{ t('ui.draft.loadNear') }}</span>
      <span class="inline-flex items-center gap-1"><span class="size-2 rounded-full bg-rose-500" />{{ t('ui.draft.loadOver') }}</span>
    </div>

    <div v-if="selected" class="rounded-xl bg-white px-3 py-2 text-xs dark:bg-slate-800">
      <p class="font-bold capitalize">{{ selectedLabel }}</p>
      <p v-if="selected === examDate" class="text-rose-600 dark:text-rose-300">{{ t('ui.draft.examDay') }}</p>
      <template v-else>
        <div v-if="selectedExisting.length" class="mt-1">
          <p class="font-semibold">{{ t('ui.draft.alreadyPlanned', { min: selectedExistingTotal }) }}</p>
          <ul class="list-inside list-disc text-slate-600 dark:text-slate-300">
            <li v-for="x in selectedExisting" :key="x.subject">{{ x.subject }}: {{ x.minutes }} {{ t('ui.draft.min') }}</li>
          </ul>
        </div>
        <div v-if="selectedTopics.length" class="mt-1">
          <p class="font-semibold">{{ t('ui.draft.newOnDay') }}</p>
          <ul class="list-inside list-disc">
            <li v-for="(topic, i) in selectedTopics" :key="i">{{ topic.name }} (~{{ topic.minutes }} {{ t('ui.draft.min') }})</li>
          </ul>
        </div>
        <p v-else class="mt-1 text-slate-500 dark:text-slate-400">{{ t('ui.draft.noTopicsDay') }}</p>
        <p
          class="mt-1 font-bold"
          :class="loadLevel(selected) === 'over' ? 'text-rose-600 dark:text-rose-300' : loadLevel(selected) === 'near' ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'"
        >{{ t('ui.draft.dayTotal', { min: selectedTotal, budget: budgetOf(selected) }) }}</p>
      </template>
    </div>
  </div>
</template>
