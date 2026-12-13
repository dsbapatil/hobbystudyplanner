<script setup lang="ts">
import type { Exam, StudyItem } from '#shared/types/planner'
import { daysBetween } from '#shared/utils/dates'
import { notePreviewText } from '#shared/utils/notes'

const props = defineProps<{
  exam: Exam
  items: StudyItem[]
  today: string
}>()

const { t } = useI18n()
const { toggleDone, updateItemNotes, openTaskBook } = usePlanner()
const { formatDate } = useUiText()

const drafts = reactive<Record<number, string>>({})
const savingId = ref<number | null>(null)
const expanded = ref(true)

watch(
  () => props.items,
  (list) => {
    for (const it of list) {
      if (!(it.id in drafts)) drafts[it.id] = it.notes ?? ''
    }
  },
  { immediate: true, deep: true }
)

const total = computed(() => props.items.length)
const doneCount = computed(() => props.items.filter((i) => i.status === 'done').length)
const overdueCount = computed(() =>
  props.items.filter((i) => i.status === 'pending' && (i.scheduledDate < props.today || i.scheduledDate >= props.exam.examDate)).length
)
const notesCount = computed(() => props.items.filter((i) => (i.notes ?? '').trim().length > 0).length)
const percent = computed(() => (total.value === 0 ? 0 : Math.round((doneCount.value / total.value) * 100)))
const daysLeft = computed(() => (props.today ? daysBetween(props.today, props.exam.examDate) : 0))

const sortedItems = computed(() => [...props.items].sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id))

async function save(item: StudyItem) {
  savingId.value = item.id
  await updateItemNotes(item, drafts[item.id] ?? '')
  savingId.value = null
}
</script>

<template>
  <section class="card space-y-3 border-t-4" :style="{ borderTopColor: exam.color }">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <p class="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          {{ exam.subject }} · {{ formatDate(exam.examDate) }}
        </p>
        <h2 class="text-lg font-bold">{{ exam.title }}</h2>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <span
          class="rounded-full px-3 py-1 text-xs font-bold"
          :class="daysLeft <= 3 ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200' : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-200'"
        >
          {{ daysLeft >= 0 ? t('ui.examDashboard.daysLeft', { count: daysLeft }) : t('ui.examDashboard.passed') }}
        </span>
        <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" @click="expanded = !expanded">
          {{ expanded ? t('ui.examDashboard.hideTopics') : t('ui.examDashboard.showTopics') }}
        </button>
      </div>
    </div>

    <div class="space-y-1">
      <div class="flex items-center justify-between text-xs font-semibold">
        <span>{{ t('ui.examDashboard.progress', { done: doneCount, total }) }}</span>
        <span class="tabular-nums">{{ percent }}%</span>
      </div>
      <div class="h-3 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
        <div class="h-full rounded-full transition-all duration-500" :style="{ width: `${percent}%`, backgroundColor: exam.color }" />
      </div>
      <div class="flex flex-wrap gap-3 text-xs text-slate-500 dark:text-slate-400">
        <span>📝 {{ t('ui.examDashboard.notesCount', { count: notesCount }) }}</span>
        <span v-if="overdueCount > 0" class="font-semibold text-amber-700 dark:text-amber-300">
          ⚠ {{ t('ui.examDashboard.overdueCount', { count: overdueCount }) }}
        </span>
      </div>
    </div>

    <div v-if="expanded" class="space-y-2 pt-1">
      <p v-if="sortedItems.length === 0" class="text-sm text-slate-500 dark:text-slate-400">{{ t('ui.examDashboard.noTopics') }}</p>
      <article
        v-for="item in sortedItems"
        :key="item.id"
        class="space-y-2 rounded-2xl bg-slate-50 p-3 dark:bg-slate-900/50"
      >
        <div class="flex items-center gap-3">
          <button
            class="flex size-9 shrink-0 items-center justify-center rounded-full border-2 text-base transition"
            :class="item.status === 'done' ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 dark:border-slate-500'"
            :aria-label="item.status === 'done' ? t('ui.checklist.untick') : t('ui.checklist.tick')"
            @click="toggleDone(item)"
          >
            <span v-if="item.status === 'done'">✓</span>
          </button>
          <button class="min-w-0 flex-1 text-left" type="button" @click="openTaskBook(item.id, 'exam')">
            <p class="font-semibold hover:text-indigo-600 dark:hover:text-indigo-300" :class="{ 'text-slate-400 line-through': item.status === 'done' }">
              {{ item.topicOrSection }}
            </p>
            <p class="text-xs text-slate-500 dark:text-slate-400">
              {{ formatDate(item.scheduledDate) }}
              <span v-if="item.status === 'spillover'"> · {{ t('ui.reshuffle.parked') }}</span>
            </p>
          </button>
          <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" @click="openTaskBook(item.id, 'exam')">
            📖 {{ t('ui.book.open') }}
          </button>
        </div>
        <button
          class="block w-full rounded-xl bg-white/80 px-3 py-2 text-left text-xs text-slate-600 hover:bg-white dark:bg-slate-800/70 dark:text-slate-300 dark:hover:bg-slate-800"
          type="button"
          @click="openTaskBook(item.id, 'exam')"
        >
          {{ notePreviewText(item.notes) || t('ui.book.clickToAddNotes') }}
        </button>
      </article>
    </div>
  </section>
</template>
