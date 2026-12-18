<script setup lang="ts">
import type { ProposedChange } from '#shared/types/planner'
import { buildProposalPreview, type PreviewDay, type PreviewMark } from '#shared/utils/proposal-preview'

// The proposal as a small calendar (next to AgendaOptions' list): which days change, how far away they are,
// what else is on them and whether a day gets too full. Tap a day to see it.
const props = defineProps<{ changes: ProposedChange[] }>()
/** The day shown under the calendar. The day list next to it sets it too. */
const selected = defineModel<string | null>('day', { default: null })

const { t, locale } = useI18n()
const { snapshot } = usePlanner()
const { formatDate } = useUiText()
const { distance, markLabel } = useAgendaText()

const preview = computed(() => (snapshot.value ? buildProposalPreview(props.changes, snapshot.value, locale.value) : null))
watch(
  preview,
  (p) => {
    if (!p) return
    if (!selected.value || !p.days.some((d) => d.date === selected.value)) selected.value = p.changedDates[0] ?? p.today
  },
  { immediate: true }
)
const selectedDay = computed(() => preview.value?.days.find((d) => d.date === selected.value) ?? null)

const weekdayNames = computed(() => {
  const f = new Intl.DateTimeFormat(locale.value, { weekday: 'narrow', timeZone: 'UTC' })
  // 2024-01-01 is a Monday.
  return Array.from({ length: 7 }, (_, n) => f.format(new Date(Date.UTC(2024, 0, 1 + n))))
})

const isOver = (d: PreviewDay) => d.loadAfter > d.budget && d.loadAfter > 0
const isPast = (d: PreviewDay) => !!preview.value && d.date < preview.value.today
const isOff = (d: PreviewDay) => d.dayType === 'weekend' || d.dayType === 'rest' || d.dayType === 'vacation'

function cellClass(d: PreviewDay): string[] {
  const out: string[] = []
  if (isPast(d)) out.push('opacity-30')
  if (d.dayType === 'vacation') out.push('bg-amber-100 dark:bg-amber-900/30')
  else if (d.dayType === 'rest') out.push('bg-rose-100 dark:bg-rose-900/30')
  else if (d.dayType === 'weekend') out.push('bg-slate-100 dark:bg-slate-700/60')
  else out.push('bg-white dark:bg-slate-800')
  if (d.date === selected.value) out.push('ring-2 ring-indigo-600 dark:ring-indigo-400')
  else if (d.changed) out.push('ring-2 ring-emerald-500')
  return out
}

function dotClass(mark: PreviewMark): string {
  if (mark === 'new' || mark === 'in') return 'ring-2 ring-emerald-500 ring-offset-1 dark:ring-offset-slate-800'
  if (mark === 'out' || mark === 'later' || mark === 'removed') return 'opacity-30'
  return ''
}

function badgeClass(mark: PreviewMark): string {
  if (mark === 'new' || mark === 'in') return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
  return 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
}

const dayTypeLabel = (d: PreviewDay) => t(`ui.dayType.${d.dayType}`)
</script>

<template>
  <div v-if="preview && preview.changedDates.length" class="space-y-3 rounded-2xl bg-slate-50 p-3 dark:bg-slate-900/50">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
      <span class="inline-flex items-center gap-1"><span class="size-3 rounded-full bg-indigo-400 ring-2 ring-emerald-500 ring-offset-1" />{{ t('ui.preview.legendNew') }}</span>
      <span class="inline-flex items-center gap-1"><span class="size-3 rounded-full bg-indigo-400 opacity-30" />{{ t('ui.preview.legendAway') }}</span>
      <span class="inline-flex items-center gap-1">⚠️ {{ t('ui.preview.legendFull') }}</span>
      <span class="inline-flex items-center gap-1">📝 {{ t('ui.preview.legendExam') }}</span>
    </div>

    <div class="grid grid-cols-7 gap-1 text-center" role="grid" :aria-label="t('ui.preview.label')">
      <span v-for="(w, n) in weekdayNames" :key="`w${n}`" class="text-xs font-bold text-slate-500 dark:text-slate-400">{{ w }}</span>
      <button
        v-for="d in preview.days"
        :key="d.date"
        type="button"
        class="relative flex min-h-12 flex-col items-center gap-0.5 rounded-lg p-0.5 text-xs transition"
        :class="cellClass(d)"
        :disabled="isPast(d)"
        :aria-label="`${formatDate(d.date)}${d.changed ? ' · ' + t('ui.preview.changes') : ''}`"
        :aria-pressed="d.date === selected"
        @click="selected = d.date"
      >
        <span class="font-semibold" :class="d.date === preview.today ? 'rounded-full bg-indigo-600 px-1.5 text-white' : ''">{{ Number(d.date.slice(8)) }}</span>
        <span class="flex flex-wrap justify-center gap-0.5">
          <span v-if="d.exams.some((e) => e.mark !== 'out')" aria-hidden="true">📝</span>
          <span
            v-for="e in d.entries.slice(0, 4)"
            :key="e.key"
            class="size-2 rounded-full"
            :class="dotClass(e.mark)"
            :style="{ backgroundColor: e.color }"
          />
          <span v-if="d.entries.length > 4" class="leading-none text-slate-500">+</span>
        </span>
        <span v-if="isOver(d)" class="absolute -right-1 -top-1 text-[10px]" aria-hidden="true">⚠️</span>
      </button>
    </div>

    <div v-if="selectedDay" class="space-y-2 rounded-xl bg-white p-3 dark:bg-slate-800" aria-live="polite">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <p class="font-bold">{{ formatDate(selectedDay.date, 'long') }}</p>
        <p class="text-sm font-semibold text-indigo-700 dark:text-indigo-300">{{ distance(selectedDay.date) }}</p>
      </div>
      <p class="text-xs text-slate-600 dark:text-slate-300">
        <template v-if="selectedDay.dayType !== selectedDay.dayTypeBefore">
          {{ t(`ui.dayType.${selectedDay.dayTypeBefore}`) }} → <b>{{ dayTypeLabel(selectedDay) }}</b>
        </template>
        <template v-else>{{ dayTypeLabel(selectedDay) }}</template>
        <template v-if="selectedDay.session !== 'normal' && !isOff(selectedDay)"> · {{ t(`ui.session.${selectedDay.session}`) }}</template>
      </p>

      <div v-if="selectedDay.budget > 0 || selectedDay.loadAfter > 0" class="space-y-1">
        <div class="flex justify-between text-xs">
          <span>{{ t('ui.preview.studyTime') }}</span>
          <span class="tabular-nums" :class="isOver(selectedDay) ? 'font-bold text-rose-700 dark:text-rose-300' : ''">
            <template v-if="selectedDay.loadBefore !== selectedDay.loadAfter">{{ selectedDay.loadBefore }} → </template>{{ t('ui.preview.ofMinutes', { load: selectedDay.loadAfter, budget: selectedDay.budget }) }}
          </span>
        </div>
        <div class="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
          <div
            class="h-full rounded-full"
            :class="isOver(selectedDay) ? 'bg-rose-500' : 'bg-emerald-500'"
            :style="{ width: `${Math.min(100, selectedDay.budget ? (selectedDay.loadAfter / selectedDay.budget) * 100 : 100)}%` }"
          />
        </div>
        <p v-if="isOver(selectedDay)" class="text-xs font-medium text-rose-700 dark:text-rose-300">⚠️ {{ t('ui.preview.tooFull') }}</p>
      </div>

      <ul class="space-y-1 text-sm">
        <li v-for="(e, n) in selectedDay.exams" :key="`x${n}`" class="flex flex-wrap items-center gap-2" :class="e.mark === 'out' ? 'line-through opacity-60' : 'font-bold'">
          <span aria-hidden="true">📝</span>
          <span>{{ e.subject }}: {{ e.title }}</span>
          <span v-if="e.mark === 'new' || e.mark === 'in'" class="rounded-full px-2 py-0.5 text-xs" :class="badgeClass('new')">{{ t('ui.preview.examHere') }}</span>
        </li>
        <li v-for="e in selectedDay.entries" :key="e.key" class="flex flex-wrap items-center gap-2" :class="{ 'opacity-60': e.mark === 'out' || e.mark === 'later' || e.mark === 'removed' }">
          <span class="size-2.5 shrink-0 rounded-full" :style="{ backgroundColor: e.color }" />
          <span :class="{ 'line-through': e.mark === 'out' || e.mark === 'later' || e.mark === 'removed' }">{{ e.subject }}: {{ e.topic }}</span>
          <span class="text-xs text-slate-500 dark:text-slate-400">{{ e.minutes }} {{ t('ui.preview.min') }}</span>
          <span v-if="e.mark !== 'same'" class="rounded-full px-2 py-0.5 text-xs font-semibold" :class="badgeClass(e.mark)">{{ markLabel(e.mark, e.otherDate) }}</span>
        </li>
        <li v-for="(c, n) in selectedDay.commitments" :key="`c${n}`" class="flex items-center gap-2 text-slate-600 dark:text-slate-300">
          <span aria-hidden="true">⏰</span>
          <span>{{ c.name }}</span>
          <span class="text-xs">{{ c.minutes }} {{ t('ui.preview.min') }}</span>
        </li>
        <li v-if="!selectedDay.exams.length && !selectedDay.entries.length && !selectedDay.commitments.length" class="text-slate-500 dark:text-slate-400">
          {{ t('ui.preview.empty') }}
        </li>
      </ul>
    </div>
  </div>
</template>
