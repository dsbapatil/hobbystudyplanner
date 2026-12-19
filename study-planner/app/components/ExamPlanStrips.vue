<script setup lang="ts">
import type { ProposedChange } from '#shared/types/planner'
import { buildProposalPreview, type PreviewDay, type PreviewEntry } from '#shared/utils/proposal-preview'

// Under the option cards: for each exam the chosen option touches, the new plan as a row of day boxes
// (today → exam day). Box colour = how full that day gets (all subjects together); arrows slide the row.
const props = defineProps<{ changes: ProposedChange[] }>()

const VISIBLE = 4
type Load = 'green' | 'yellow' | 'orange' | 'red'

const { t, locale } = useI18n()
const { snapshot } = usePlanner()
const { formatDate } = useUiText()
const { markLabel } = useAgendaText()

const preview = computed(() => (snapshot.value ? buildProposalPreview(props.changes, snapshot.value, locale.value) : null))

interface Strip {
  key: string
  subject: string
  title: string
  color: string
  examDate: string
  days: { day: PreviewDay; entries: PreviewEntry[]; others: PreviewEntry[]; load: Load; isExam: boolean }[]
  firstChanged: number
}

/** Weather thermometer: how many tasks the day holds in total (all exams and subjects), after the change. */
function loadOf(d: PreviewDay): Load {
  const n = d.entries.filter((e) => e.mark !== 'out' && e.mark !== 'later' && e.mark !== 'removed').length
  return n >= 4 ? 'red' : n === 3 ? 'orange' : n === 2 ? 'yellow' : 'green'
}
const taskCount = (d: PreviewDay) => d.entries.filter((e) => e.mark !== 'out' && e.mark !== 'later' && e.mark !== 'removed').length

const strips = computed<Strip[]>(() => {
  const p = preview.value
  if (!p) return []
  // Exams the option touches: a task of theirs changes, or the test day itself moves.
  const affected = new Set<string>()
  for (const d of p.days) {
    for (const e of d.entries) if (e.mark !== 'same' && e.examKey) affected.add(e.examKey)
    for (const x of d.exams) if (x.mark !== 'same') affected.add(x.examKey)
  }
  const out: Strip[] = []
  for (const key of affected) {
    let exam: { subject: string; title: string; color: string; date: string } | null = null
    for (const d of p.days) {
      const x = d.exams.find((e) => e.examKey === key && e.mark !== 'out')
      if (x) exam = { subject: x.subject, title: x.title, color: x.color, date: d.date }
    }
    if (!exam || exam.date < p.today) continue
    const days = p.days
      .filter((d) => d.date >= p.today && d.date <= exam!.date)
      .filter((d) => d.date === exam!.date || d.entries.some((e) => e.examKey === key))
      .map((day) => ({
        day,
        entries: day.entries.filter((e) => e.examKey === key),
        others: day.entries.filter((e) => e.examKey !== key && e.mark !== 'out' && e.mark !== 'later' && e.mark !== 'removed'),
        load: loadOf(day),
        isExam: day.date === exam!.date
      }))
    const firstChanged = Math.max(0, days.findIndex((d) => d.entries.some((e) => e.mark !== 'same')))
    out.push({ key, ...exam, examDate: exam.date, days, firstChanged })
  }
  return out.sort((a, b) => a.examDate.localeCompare(b.examDate))
})

const offsets = ref<Record<string, number>>({})
watch(strips, () => { offsets.value = {} })
const maxOffset = (s: Strip) => Math.max(0, s.days.length - VISIBLE)
const offsetOf = (s: Strip) => Math.min(offsets.value[s.key] ?? Math.min(s.firstChanged, maxOffset(s)), maxOffset(s))
const shift = (s: Strip, delta: number) => { offsets.value = { ...offsets.value, [s.key]: Math.max(0, Math.min(maxOffset(s), offsetOf(s) + delta)) } }

const SCALE: Record<Load, { color: string; steps: number }> = {
  green: { color: '#DCEFE7', steps: 1 },
  yellow: { color: '#F5E9A9', steps: 2 },
  orange: { color: '#F5C58E', steps: 3 },
  red: { color: '#E99A9A', steps: 4 }
}
const LOADS = Object.keys(SCALE) as Load[]
const gone = (e: PreviewEntry) => e.mark === 'out' || e.mark === 'later' || e.mark === 'removed'
</script>

<template>
  <div v-if="strips.length" class="space-y-3 rounded-2xl bg-slate-50 p-3 dark:bg-slate-900/50">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
      <span class="font-semibold">{{ t('ui.preview.workload') }}</span>
      <span v-for="l in LOADS" :key="l" class="inline-flex items-center gap-1">
        <span class="size-3.5 rounded-full border border-slate-300" :style="{ backgroundColor: SCALE[l].color }" />{{ t(`ui.preview.load.${l}`) }}
      </span>
    </div>

    <section v-for="s in strips" :key="s.key" class="space-y-1.5">
      <p class="flex flex-wrap items-center gap-x-2 text-sm">
        <span class="size-3 rounded-full" :style="{ backgroundColor: s.color }" />
        <b>📝 {{ s.subject }}: {{ s.title }}</b>
        <span class="text-slate-600 dark:text-slate-300">{{ formatDate(s.examDate) }}</span>
      </p>
      <div class="flex items-stretch gap-2">
        <button type="button" class="btn btn-soft !min-h-0 !px-2.5" :disabled="offsetOf(s) === 0" :aria-label="t('ui.preview.earlier')" @click="shift(s, -1)">←</button>
        <div class="grid min-w-0 flex-1 grid-cols-2 gap-2 @xl:grid-cols-4">
          <div
            v-for="d in s.days.slice(offsetOf(s), offsetOf(s) + VISIBLE)"
            :key="d.day.date"
            class="rounded-xl border border-slate-200 bg-white p-2.5 text-xs text-[#202938]"
            :class="d.isExam ? 'ring-2 ring-inset ring-amber-500' : ''"
          >
            <p class="text-sm font-semibold">{{ formatDate(d.day.date) }}</p>
            <p class="text-xs">{{ t('ui.preview.taskCount', { count: taskCount(d.day) }) }}</p>
            <div class="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100" role="img" :aria-label="t(`ui.preview.load.${d.load}`)">
              <div class="h-full rounded-full" :style="{ width: `${Math.max(8, Math.min(100, (taskCount(d.day) / 4) * 100))}%`, backgroundColor: SCALE[d.load].color }" />
            </div>
            <ul class="mt-2 space-y-1 border-t border-slate-200 pt-2">
              <li v-if="d.isExam" class="font-semibold">📝 {{ t('ui.preview.examHere') }}</li>
              <li
                v-for="e in d.entries"
                :key="e.key"
                class="flex flex-wrap items-center gap-x-1 rounded-md px-1.5 py-0.5"
                :class="e.mark === 'new' || e.mark === 'in' ? 'bg-[#F5E9A9] font-semibold' : ''"
              >
                <span :class="{ 'line-through': gone(e) }">{{ e.topic }}</span>
                <span v-if="e.mark !== 'same'" class="text-[11px]">{{ markLabel(e.mark, e.otherDate) }}</span>
              </li>
              <li v-for="e in d.others" :key="`o${e.key}`" class="px-1.5 py-0.5">{{ e.subject }}: {{ e.topic }}</li>
              <li v-if="!d.entries.length && !d.others.length && !d.isExam">{{ t('ui.preview.empty') }}</li>
            </ul>
          </div>
        </div>
        <button type="button" class="btn btn-soft !min-h-0 !px-2.5" :disabled="offsetOf(s) >= maxOffset(s)" :aria-label="t('ui.preview.later2')" @click="shift(s, 1)">→</button>
      </div>
    </section>
  </div>
  <!-- Nothing exam-related changes (e.g. a day off): the plain calendar preview. -->
  <ProposalPreview v-else :changes="changes" />
</template>
