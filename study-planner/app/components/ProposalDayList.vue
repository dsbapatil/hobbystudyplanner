<script setup lang="ts">
import type { ProposedChange } from '#shared/types/planner'
import { buildProposalPreview, type PreviewDay, type PreviewEntry } from '#shared/utils/proposal-preview'

// One option of a proposal, told per day: "Sat 19 Dec · tomorrow → Maths: s1 (from Fri 18 Dec)".
// A kid reads which subject lands on which day instead of a list of topic names. Tap a day to see it in the calendar.
const props = defineProps<{ changes: ProposedChange[]; selectedDay?: string | null; interactive?: boolean }>()
const emit = defineEmits<{ pick: [date: string] }>()

const { t, locale } = useI18n()
const { snapshot } = usePlanner()
const { formatDate } = useUiText()
const { distance, markLabel } = useAgendaText()

const preview = computed(() => (snapshot.value ? buildProposalPreview(props.changes, snapshot.value, locale.value) : null))

interface DayGroup {
  day: PreviewDay
  /** A task moving away shows up on the day it lands ("from …"), not twice. */
  entries: PreviewEntry[]
  over: boolean
}

const groups = computed<DayGroup[]>(() =>
  (preview.value?.days ?? [])
    .filter((d) => d.changed)
    .map((day) => ({
      day,
      entries: day.entries.filter((e) => e.mark === 'new' || e.mark === 'in' || e.mark === 'later' || e.mark === 'removed'),
      over: day.loadAfter > day.budget && day.loadAfter > day.loadBefore
    }))
    .filter((g) => g.entries.length || g.day.dayChanged || g.day.exams.some((e) => e.mark !== 'same'))
)

const dayIcon = (d: PreviewDay) => (d.dayType === 'rest' ? '😴' : d.dayType === 'vacation' ? '🏖' : d.session !== 'normal' ? '⏱' : '🏫')
</script>

<template>
  <ol v-if="groups.length" class="space-y-2">
    <li v-for="g in groups" :key="g.day.date">
      <component
        :is="interactive ? 'button' : 'div'"
        :type="interactive ? 'button' : undefined"
        class="w-full rounded-xl px-2 py-1.5 text-left transition"
        :class="[interactive ? 'hover:bg-indigo-50 dark:hover:bg-slate-700' : '', selectedDay === g.day.date ? 'bg-indigo-50 dark:bg-slate-700' : '']"
        @click="interactive && emit('pick', g.day.date)"
      >
        <p class="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span class="font-bold">{{ formatDate(g.day.date) }}</span>
          <span class="text-xs font-semibold text-indigo-700 dark:text-indigo-300">{{ distance(g.day.date) }}</span>
          <span v-if="g.over" class="text-xs font-semibold text-rose-700 dark:text-rose-300">⚠️ {{ t('ui.preview.legendFull') }}</span>
        </p>
        <ul class="mt-1 space-y-1 text-sm">
          <li v-if="g.day.dayChanged" class="flex items-center gap-2">
            <span aria-hidden="true">{{ dayIcon(g.day) }}</span>
            <span>
              <template v-if="g.day.dayType !== g.day.dayTypeBefore">{{ t(`ui.dayType.${g.day.dayType}`) }}</template>
              <template v-else>{{ t('ui.preview.longerSession', { session: t(`ui.session.${g.day.session}`) }) }}</template>
            </span>
          </li>
          <li v-for="(e, n) in g.day.exams.filter((x) => x.mark === 'new' || x.mark === 'in')" :key="`x${n}`" class="flex items-center gap-2 font-semibold">
            <span aria-hidden="true">📝</span>
            <span>{{ e.subject }}: {{ e.title }}</span>
          </li>
          <li v-for="e in g.entries" :key="e.key" class="flex flex-wrap items-center gap-x-2">
            <span class="size-2.5 shrink-0 rounded-full" :style="{ backgroundColor: e.color }" />
            <span :class="{ 'line-through opacity-60': e.mark === 'later' || e.mark === 'removed' }"><b>{{ e.subject }}</b>: {{ e.topic }}</span>
            <span class="text-xs text-slate-500 dark:text-slate-400">{{ markLabel(e.mark, e.otherDate) }}</span>
          </li>
        </ul>
      </component>
    </li>
  </ol>
  <!-- Nothing to show per day (or the plan cannot be simulated): the caller's plain lines. -->
  <slot v-else />
</template>
