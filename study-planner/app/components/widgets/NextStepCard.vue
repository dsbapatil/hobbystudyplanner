<script setup lang="ts">
import type { IsoDate, StudyItem } from '#shared/types/planner'
import { notePreviewText } from '#shared/utils/notes'
import { colorForSubject } from '#shared/utils/palette'
import { visibleItemsOn } from '#shared/utils/rules'
import { filterItemsByScope } from '#shared/utils/surface'

const props = defineProps<{
  date?: IsoDate
  subject?: string
  examId?: number
  spotlightTaskId?: number
}>()

const { t } = useI18n()
const { snapshot, surface, toggleDone, markMadeProgress, hasMadeProgress, openTaskBook, dispatch } = usePlanner()
const { relativeDate } = useUiText()

const focusDate = computed(() => props.date ?? surface.value?.focusDate ?? '')
const effectiveScope = computed(() => ({
  subject: props.subject ?? surface.value?.scope?.subject,
  examId: props.examId ?? surface.value?.scope?.examId,
  spotlightTaskId: props.spotlightTaskId ?? surface.value?.scope?.spotlightTaskId
}))

const pendingTasks = computed<StudyItem[]>(() => {
  if (!snapshot.value || !focusDate.value) return []
  const visible = visibleItemsOn(focusDate.value, snapshot.value).filter((i) => i.status === 'pending')
  const scoped = filterItemsByScope(visible, effectiveScope.value)
  return scoped.length > 0 ? scoped : visible
})

const currentIndex = computed(() => {
  const id = effectiveScope.value.spotlightTaskId
  if (id == null) return 0
  const idx = pendingTasks.value.findIndex((i) => i.id === id)
  return idx >= 0 ? idx : 0
})

const task = computed<StudyItem | null>(() => pendingTasks.value[currentIndex.value] ?? null)

const accentColor = computed(() => {
  if (!task.value) return '#6366f1'
  return snapshot.value?.exams.find((e) => e.id === task.value?.examId)?.color ?? colorForSubject(task.value.subject)
})

const preview = computed(() => (task.value ? notePreviewText(task.value.notes) : ''))
const busy = ref(false)

async function celebrate(big: boolean) {
  const confetti = (await import('canvas-confetti')).default
  confetti({ particleCount: big ? 160 : 40, spread: big ? 100 : 55, origin: { y: 0.7 }, disableForReducedMotion: true })
}

async function completeTask() {
  if (!task.value || busy.value) return
  busy.value = true
  const result = await toggleDone(task.value)
  busy.value = false
  if (result === 'done' || result === 'day_completed') {
    celebrate(result === 'day_completed')
  }
}

function madeProgress() {
  if (!task.value) return
  markMadeProgress(task.value)
}

function switchTask() {
  if (pendingTasks.value.length <= 1) return
  const next = pendingTasks.value[(currentIndex.value + 1) % pendingTasks.value.length]!
  dispatch({ source: 'human', type: 'next_step_switched', taskId: next.id })
}
</script>

<template>
  <section class="card space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <p class="text-xs font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-300">
          {{ t('ui.nextStep.heading') }}
        </p>
        <p class="text-xs text-slate-500 dark:text-slate-400">
          {{ focusDate ? relativeDate(focusDate) : '' }}
          <span v-if="pendingTasks.length > 1"> · {{ currentIndex + 1 }} / {{ pendingTasks.length }}</span>
        </p>
      </div>
      <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" @click="dispatch({ source: 'human', type: 'layout_reset' })">
        {{ t('ui.surface.usualView') }}
      </button>
    </div>

    <div
      v-if="task"
      class="space-y-4 rounded-3xl border-l-8 bg-slate-50 p-5 dark:bg-slate-900/50"
      :style="{ borderLeftColor: accentColor }"
    >
      <div class="flex flex-wrap items-center gap-2">
        <span class="rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700">
          {{ task.subject }}
        </span>
        <span class="text-xs text-slate-500 dark:text-slate-400">
          {{ t(`ui.category.${task.category}`) }}
        </span>
        <span
          v-if="hasMadeProgress(task.id)"
          class="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200"
        >
          {{ t('ui.nextStep.inProgress') }}
        </span>
      </div>

      <h2 class="text-xl font-bold leading-snug text-slate-900 dark:text-slate-50">
        {{ task.topicOrSection }}
      </h2>

      <p v-if="preview" class="rounded-2xl bg-white/80 p-3 text-sm text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
        📝 {{ preview }}
      </p>

      <div class="flex flex-wrap gap-2 pt-1">
        <button class="btn btn-primary flex-1" type="button" :disabled="busy" @click="completeTask">
          ✓ {{ t('ui.nextStep.done') }}
        </button>
        <button class="btn btn-soft flex-1" type="button" :disabled="busy" @click="madeProgress">
          {{ t('ui.nextStep.madeProgress') }}
        </button>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
        <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" @click="openTaskBook(task.id, 'day')">
          📝 {{ t('ui.nextStep.openNotes') }}
        </button>
        <button
          v-if="pendingTasks.length > 1"
          class="btn btn-soft !min-h-11 !px-3 text-xs"
          type="button"
          @click="switchTask"
        >
          {{ t('ui.nextStep.switchTask') }}
        </button>
      </div>
    </div>

    <p v-else class="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
      {{ t('ui.checklist.empty') }}
    </p>
  </section>
</template>
