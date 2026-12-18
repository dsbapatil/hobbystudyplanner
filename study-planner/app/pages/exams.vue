<script setup lang="ts">
import { daysBetween } from '#shared/utils/dates'
const { t } = useI18n()
const { formatDate } = useUiText()
const { snapshot, today, status, init, dispatch } = usePlanner()
const showManage = ref(false)

onMounted(async () => {
  if (!snapshot.value && status.value === 'idle') await init()
})

const allExams = computed(() => snapshot.value?.exams ?? [])

type TimeFilter = 'upcoming' | 'past' | 'all'
const timeFilter = ref<TimeFilter>('upcoming')
const subjectFilter = ref<string>('')
const selectedId = ref<number | null>(null)

const isPast = (e: { examDate: string }) => !!today.value && e.examDate < today.value

const subjects = computed(() => {
  const map = new Map<string, string>()
  for (const e of allExams.value) if (!map.has(e.subject)) map.set(e.subject, e.color)
  return [...map.entries()].map(([name, color]) => ({ name, color })).sort((a, b) => a.name.localeCompare(b.name))
})

const bySubject = computed(() => allExams.value.filter((e) => !subjectFilter.value || e.subject === subjectFilter.value))
const counts = computed(() => ({
  upcoming: bySubject.value.filter((e) => !isPast(e)).length,
  past: bySubject.value.filter(isPast).length,
  all: bySubject.value.length
}))
function subjectCount(name: string) {
  return allExams.value.filter((e) => e.subject === name && (timeFilter.value === 'all' || (timeFilter.value === 'past') === isPast(e))).length
}

const exams = computed(() => {
  const list = bySubject.value.filter((e) => timeFilter.value === 'all' || (timeFilter.value === 'past') === isPast(e))
  return [...list].sort((a, b) => (timeFilter.value === 'past' ? b.examDate.localeCompare(a.examDate) : a.examDate.localeCompare(b.examDate)))
})

const nextExam = computed(() => allExams.value.filter((e) => !isPast(e)).sort((a, b) => a.examDate.localeCompare(b.examDate))[0] ?? null)

const selected = computed(() => exams.value.find((e) => e.id === selectedId.value) ?? null)
watch([timeFilter, subjectFilter], () => { selectedId.value = null })

function itemsFor(examId: number) {
  return (snapshot.value?.items ?? []).filter((i) => i.examId === examId)
}

function stats(exam: { id: number; examDate: string }) {
  const items = itemsFor(exam.id)
  const done = items.filter((i) => i.status === 'done').length
  const overdue = items.filter((i) => i.status === 'pending' && (i.scheduledDate < today.value || i.scheduledDate >= exam.examDate)).length
  return { total: items.length, done, overdue, percent: items.length ? Math.round((done / items.length) * 100) : 0 }
}

function badge(exam: { examDate: string }) {
  const d = daysBetween(today.value, exam.examDate)
  if (d < 0) return { text: t('ui.examDashboard.doneBadge'), cls: 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300' }
  if (d === 0) return { text: t('ui.examDashboard.today'), cls: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200' }
  if (d === 1) return { text: t('ui.examDashboard.tomorrow'), cls: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200' }
  return {
    text: t('ui.examDashboard.inDays', { count: d }),
    cls: d <= 3 ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200' : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-200'
  }
}

const overall = computed(() => {
  const all = (snapshot.value?.items ?? []).filter((i) => i.category === 'exam_prep')
  const done = all.filter((i) => i.status === 'done').length
  return { total: all.length, done, percent: all.length ? Math.round((done / all.length) * 100) : 0 }
})

const chip = 'min-h-11 rounded-full border px-4 text-sm font-semibold transition'
const chipOn = 'border-indigo-600 bg-indigo-600 text-white'
const chipOff = 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'

async function planNewExam() {
  dispatch({ source: 'human', type: 'add_exam_clicked' })
  await navigateTo('/')
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h1 class="text-xl font-bold">{{ t('ui.examDashboard.title') }}</h1>
        <p class="text-sm text-slate-500 dark:text-slate-400">{{ t('ui.examDashboard.subtitle') }}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button v-if="exams.length > 0" class="btn btn-soft" type="button" @click="showManage = true">{{ t('ui.exams.manage') }}</button>
        <button class="btn btn-primary" type="button" @click="planNewExam">{{ t('ui.assistant.addExam') }}</button>
      </div>
    </div>

    <div v-if="allExams.length > 0" class="card flex flex-wrap items-center gap-x-6 gap-y-3 !p-4">
      <div class="shrink-0">
        <p class="text-xs font-bold uppercase text-slate-500 dark:text-slate-400">{{ t('ui.examDashboard.overall') }}</p>
        <p class="text-xl font-extrabold">{{ overall.done }} / {{ overall.total }} <span class="text-sm font-semibold text-indigo-600 dark:text-indigo-300">({{ overall.percent }}%)</span></p>
      </div>
      <div class="h-3 min-w-32 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
        <div class="h-full rounded-full bg-indigo-600 transition-all duration-500" :style="{ width: `${overall.percent}%` }" />
      </div>
      <button
        v-if="nextExam"
        type="button"
        class="flex min-h-11 items-center gap-2 rounded-2xl bg-slate-50 px-3 py-1.5 text-left text-sm dark:bg-slate-900/50"
        @click="timeFilter = 'upcoming'; subjectFilter = ''; selectedId = nextExam.id"
      >
        <span class="size-3 shrink-0 rounded-full" :style="{ backgroundColor: nextExam.color }" />
        <span>
          <span class="block text-xs font-bold uppercase text-slate-500 dark:text-slate-400">{{ t('ui.examDashboard.nextExam') }}</span>
          <span class="font-semibold">{{ nextExam.subject }} · {{ badge(nextExam).text }}</span>
        </span>
      </button>
    </div>

    <div v-if="allExams.length === 0" class="card py-8 text-center space-y-3">
      <p class="text-slate-500 dark:text-slate-400">{{ t('ui.exams.empty') }}</p>
      <button class="btn btn-primary" type="button" @click="planNewExam">{{ t('ui.assistant.addExam') }}</button>
    </div>

    <template v-else>
      <div class="space-y-2" role="group" :aria-label="t('ui.examDashboard.filterLabel')">
        <div class="flex flex-wrap gap-2">
          <button v-for="f in (['upcoming', 'past', 'all'] as const)" :key="f" type="button" :class="[chip, timeFilter === f ? chipOn : chipOff]" :aria-pressed="timeFilter === f" @click="timeFilter = f">
            {{ t(`ui.examDashboard.${f}`) }} ({{ counts[f] }})
          </button>
        </div>
        <div v-if="subjects.length > 1" class="flex flex-wrap gap-2">
          <button type="button" :class="[chip, !subjectFilter ? chipOn : chipOff]" :aria-pressed="!subjectFilter" @click="subjectFilter = ''">
            {{ t('ui.examDashboard.allSubjects') }}
          </button>
          <button v-for="s in subjects" :key="s.name" type="button" class="inline-flex items-center gap-2" :class="[chip, subjectFilter === s.name ? chipOn : chipOff]" :aria-pressed="subjectFilter === s.name" @click="subjectFilter = subjectFilter === s.name ? '' : s.name">
            <span class="size-3 rounded-full" :style="{ backgroundColor: s.color }" />
            {{ s.name }} ({{ subjectCount(s.name) }})
          </button>
        </div>
      </div>

      <p v-if="exams.length === 0" class="card py-6 text-center text-slate-500 dark:text-slate-400">
        {{ subjectFilter ? t('ui.examDashboard.emptyFilter') : timeFilter === 'past' ? t('ui.examDashboard.emptyPast') : t('ui.examDashboard.emptyUpcoming') }}
      </p>

      <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <button
          v-for="exam in exams"
          :key="exam.id"
          type="button"
          class="card flex h-full flex-col justify-between gap-3 border-t-4 text-left transition hover:shadow-md focus-visible:outline-2 focus-visible:outline-indigo-500"
          :class="[selectedId === exam.id ? 'ring-2 ring-indigo-500' : '', isPast(exam) ? 'opacity-70' : '']"
          :style="{ borderTopColor: exam.color }"
          :aria-expanded="selectedId === exam.id"
          @click="selectedId = selectedId === exam.id ? null : exam.id"
        >
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <p class="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                <span class="size-3 shrink-0 rounded-full" :style="{ backgroundColor: exam.color }" />
                <span class="truncate">{{ exam.subject }}</span>
              </p>
              <h2 class="truncate text-base font-bold">{{ exam.title }}</h2>
              <p class="text-xs text-slate-500 dark:text-slate-400">{{ formatDate(exam.examDate) }}</p>
            </div>
            <span class="shrink-0 rounded-full px-3 py-1 text-xs font-bold" :class="badge(exam).cls">{{ badge(exam).text }}</span>
          </div>
          <div class="space-y-1">
            <div class="flex items-center justify-between text-xs font-semibold">
              <span>{{ t('ui.examDashboard.progress', { done: stats(exam).done, total: stats(exam).total }) }}</span>
              <span class="tabular-nums">{{ stats(exam).percent }}%</span>
            </div>
            <div class="h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
              <div class="h-full rounded-full transition-all duration-500" :style="{ width: `${stats(exam).percent}%`, backgroundColor: exam.color }" />
            </div>
            <p v-if="stats(exam).overdue > 0" class="text-xs font-semibold text-amber-700 dark:text-amber-300">⚠ {{ t('ui.examDashboard.overdueCount', { count: stats(exam).overdue }) }}</p>
          </div>
        </button>
      </div>

      <p v-if="exams.length > 0 && !selected" class="text-center text-sm text-slate-500 dark:text-slate-400">{{ t('ui.examDashboard.tapToOpen') }}</p>

      <ExamProgressCard v-if="selected" :key="selected.id" :exam="selected" :items="itemsFor(selected.id)" :today="today" />
    </template>

    <ExamManager :open="showManage" @close="showManage = false" />
  </div>
</template>
