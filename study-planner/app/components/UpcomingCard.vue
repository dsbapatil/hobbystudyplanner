<script setup lang="ts">
import type { IsoDate } from '#shared/types/planner'
import { addDays, daysBetween } from '#shared/utils/dates'
import { colorForSubject } from '#shared/utils/palette'
import { effectiveDayType, visibleItemsOn } from '#shared/utils/rules'

// Home "Coming up": the next 7 days as big tiles (tap one to see that day's tasks) and the next exams.
const { t, locale } = useI18n()
const { snapshot, home, today, dispatch } = usePlanner()

const weekday = computed(() => new Intl.DateTimeFormat(locale.value, { weekday: 'short', timeZone: 'UTC' }))
const dayMonth = computed(() => new Intl.DateTimeFormat(locale.value, { day: 'numeric', month: 'short', timeZone: 'UTC' }))
const utc = (d: IsoDate) => new Date(`${d}T00:00:00Z`)

const colorOf = (subject: string) => snapshot.value?.exams.find((e) => e.subject === subject)?.color ?? colorForSubject(subject)

const days = computed(() => {
  const s = snapshot.value
  if (!s || !today.value) return []
  return Array.from({ length: 7 }, (_, n) => {
    const date = addDays(today.value, n)
    const items = visibleItemsOn(date, s).filter((i) => i.status !== 'spillover')
    const subjects = [...new Set(items.map((i) => i.subject))]
    const type = effectiveDayType(date, s.overrides)
    return {
      date,
      name: n === 0 ? t('ui.examDashboard.today') : weekday.value.format(utc(date)),
      label: dayMonth.value.format(utc(date)),
      count: items.length,
      left: items.filter((i) => i.status !== 'done').length,
      dots: subjects.slice(0, 5).map(colorOf),
      exams: s.exams.filter((e) => e.examDate === date),
      icon: type === 'vacation' ? '🏖' : type === 'rest' ? '😴' : ''
    }
  })
})

/** The exam's own name, unless it only repeats "Exam" or the subject. */
function ownName(e: { subject: string; title: string }): string {
  const title = e.title.trim()
  return ['exam', 'toets', e.subject.trim().toLowerCase()].includes(title.toLowerCase()) ? '' : title
}

const exams = computed(() =>
  [...(snapshot.value?.exams ?? [])]
    .filter((e) => today.value && e.examDate >= today.value)
    .sort((a, b) => a.examDate.localeCompare(b.examDate))
    .slice(0, 4)
    .map((e) => ({ ...e, name: ownName(e), days: daysBetween(today.value, e.examDate) }))
)

function daysText(d: number) {
  if (d === 0) return t('ui.examDashboard.today')
  if (d === 1) return t('ui.examDashboard.tomorrow')
  return t('ui.examDashboard.inDays', { count: d })
}
</script>

<template>
  <section class="card space-y-5" v-bind="uiWidget('UpcomingCard')">
    <h2 class="text-lg font-extrabold">{{ t('ui.upcoming.title') }}</h2>

    <div class="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-3">
      <button
        v-for="d in days"
        :key="d.date"
        v-bind="uiRefs({ date: d.date })"
        type="button"
        class="flex min-h-28 flex-col items-start gap-1.5 rounded-2xl border-2 p-4 text-left transition"
        :class="
          home?.focusDate === d.date
            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40'
            : 'border-slate-200 bg-white hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-800'
        "
        :aria-pressed="home?.focusDate === d.date"
        @click="dispatch({ type: 'date_selected', date: d.date })"
      >
        <span class="block">
          <span class="block text-lg font-extrabold capitalize leading-tight">{{ d.name }}</span>
          <span class="block text-xs text-slate-500 dark:text-slate-400">{{ d.label }}</span>
        </span>
        <span v-for="e in d.exams" :key="e.id" class="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-bold text-rose-800 dark:bg-rose-900/40 dark:text-rose-200">
          📝 {{ e.subject }}
        </span>
        <span v-if="d.icon && !d.count" class="text-2xl" aria-hidden="true">{{ d.icon }}</span>
        <template v-else-if="d.count">
          <span class="flex gap-1" aria-hidden="true">
            <span v-for="(c, i) in d.dots" :key="i" class="size-3 rounded-full" :style="{ backgroundColor: c }" />
          </span>
          <span class="text-xs font-semibold text-slate-600 dark:text-slate-300">
            {{ d.left === 0 ? `✓ ${t('ui.upcoming.allDone')}` : t('ui.upcoming.tasks', { count: d.left }) }}
          </span>
        </template>
        <span v-else class="text-xs font-semibold text-emerald-700 dark:text-emerald-300">{{ t('ui.upcoming.free') }}</span>
      </button>
    </div>

    <div v-if="exams.length" class="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
      <h3 class="text-sm font-bold text-slate-700 dark:text-slate-200">{{ t('ui.upcoming.exams') }}</h3>
      <NuxtLink
        v-for="e in exams"
        :key="e.id"
        to="/exams"
        class="flex min-h-14 items-center gap-3 rounded-2xl border-l-8 bg-slate-50 px-4 py-3 hover:bg-slate-100 dark:bg-slate-900/50 dark:hover:bg-slate-700/60"
        :style="{ borderLeftColor: e.color }"
      >
        <span class="min-w-0 flex-1">
          <span class="block truncate font-semibold">{{ e.subject }}</span>
          <span v-if="e.name" class="block truncate text-xs text-slate-500 dark:text-slate-400">{{ e.name }}</span>
        </span>
        <span
          class="shrink-0 rounded-full px-3 py-1 text-xs font-bold"
          :class="e.days <= 3 ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200' : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-200'"
        >
          {{ daysText(e.days) }}
        </span>
      </NuxtLink>
    </div>
  </section>
</template>
