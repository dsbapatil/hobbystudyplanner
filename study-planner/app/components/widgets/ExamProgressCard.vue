<script setup lang="ts">
import { addDays, daysBetween } from '#shared/utils/dates'
import { findFirstFreeDate } from '#shared/utils/slots'
import { isStudyTopic } from '#shared/utils/workload'

// ExamProgressCard (04-components.md): one exam — days left, progress, add topic, change or delete the exam —
// with the exam book under it (TaskBookCard: topics to tick on the left, the note on the right).
const props = defineProps<{
  examId: number
}>()

const { t } = useI18n()
const { snapshot, today, addExamTopic, updateExam, removeExam } = usePlanner()
const { formatDate } = useUiText()

const exam = computed(() => snapshot.value?.exams.find((e) => e.id === props.examId) ?? null)
const items = computed(() => (snapshot.value?.items ?? []).filter((i) => i.examId === props.examId && isStudyTopic(i)))

const total = computed(() => items.value.length)
const doneCount = computed(() => items.value.filter((i) => i.status === 'done').length)
const percent = computed(() => (total.value === 0 ? 0 : Math.round((doneCount.value / total.value) * 100)))
const daysLeft = computed(() => (today.value && exam.value ? daysBetween(today.value, exam.value.examDate) : 0))
const maxStudyDate = computed(() => (exam.value ? addDays(exam.value.examDate, -1) : today.value))

// ----- Add a topic: the date is optional (empty = the engine picks the day), the engine always shows its verdict -----
const showAdd = ref(false)
const addForm = reactive({ topic: '', date: '' })
const addError = ref('')
const addBusy = ref(false)

const hasFreeDate = computed(() =>
  snapshot.value && exam.value ? findFirstFreeDate({ kind: 'exam_prep', examId: exam.value.id }, snapshot.value) !== null : false
)

function toggleAdd() {
  showAdd.value = !showAdd.value
  editing.value = false
  if (showAdd.value) {
    addForm.topic = ''
    addForm.date = ''
    addError.value = ''
  }
}

async function submitAdd() {
  if (!exam.value || addBusy.value) return
  addError.value = ''
  const topic = addForm.topic.trim()
  if (!topic) {
    addError.value = t('ui.add.fillAll')
    return
  }
  addBusy.value = true
  const ok = await addExamTopic(exam.value.id, topic, addForm.date || null)
  addBusy.value = false
  if (ok) {
    addForm.topic = ''
    addForm.date = ''
  }
}

// ----- Change / delete the exam -----
const editing = ref(false)
const editForm = reactive({ title: '', examDate: '' })
const busy = ref(false)

function startEdit() {
  if (!exam.value) return
  showAdd.value = false
  editForm.title = exam.value.title
  editForm.examDate = exam.value.examDate
  editing.value = true
}

async function saveEdit() {
  const e = exam.value
  if (!e || busy.value) return
  const title = editForm.title.trim()
  busy.value = true
  const ok = await updateExam(e.id, {
    title: title && title !== e.title ? title : undefined,
    examDate: editForm.examDate && editForm.examDate !== e.examDate ? editForm.examDate : undefined
  })
  busy.value = false
  if (ok) editing.value = false
}

async function deleteExam() {
  if (!exam.value || !window.confirm(t('ui.exams.confirmDelete'))) return
  busy.value = true
  await removeExam(exam.value.id)
  busy.value = false
}
</script>

<template>
  <div v-if="exam" class="space-y-5" v-bind="uiWidget('ExamProgressCard', { examId })">
    <section class="card space-y-4 border-t-4" :style="{ borderTopColor: exam.color }">
      <form v-if="editing" class="flex flex-wrap items-center gap-2" @submit.prevent="saveEdit" @keydown.esc="editing = false">
        <input v-model="editForm.title" class="input min-w-0 flex-1" :aria-label="t('ui.draft.examTitle')" />
        <input v-model="editForm.examDate" type="date" class="input !w-auto" :min="today" :aria-label="t('ui.draft.examDate')" />
        <button class="btn btn-primary !min-h-11 text-sm" type="submit" :disabled="busy">{{ t('ui.save') }}</button>
        <button class="btn btn-soft !min-h-11 text-sm" type="button" @click="editing = false">{{ t('ui.cancel') }}</button>
      </form>
      <div v-else class="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p class="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">{{ exam.subject }} · {{ formatDate(exam.examDate) }}</p>
          <h2 class="text-xl font-bold">{{ exam.title }}</h2>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span
            class="rounded-full px-3 py-1.5 text-sm font-bold"
            :class="daysLeft <= 3 ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200' : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-200'"
          >
            {{ daysLeft >= 0 ? t('ui.examDashboard.daysLeft', { count: daysLeft }) : t('ui.examDashboard.passed') }}
          </span>
          <button class="btn btn-primary !min-h-11 !px-4 text-sm" type="button" @click="toggleAdd">
            {{ showAdd ? t('ui.cancel') : t('ui.examDashboard.addTopic') }}
          </button>
          <button class="btn btn-soft !min-h-11 !px-3 text-sm" type="button" :aria-label="t('ui.exams.manage')" :title="t('ui.exams.manage')" @click="startEdit">✎</button>
          <button class="btn btn-danger !min-h-11 !px-3 text-sm" type="button" :disabled="busy" :aria-label="t('ui.remove')" :title="t('ui.remove')" @click="deleteExam">🗑</button>
        </div>
      </div>

      <div class="space-y-1">
        <div class="flex items-center justify-between text-sm font-semibold">
          <span>{{ t('ui.examDashboard.progress', { done: doneCount, total }) }}</span>
          <span class="tabular-nums">{{ percent }}%</span>
        </div>
        <div class="h-3 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
          <div class="h-full rounded-full transition-all duration-500" :style="{ width: `${percent}%`, backgroundColor: exam.color }" />
        </div>
      </div>

      <form
        v-if="showAdd"
        class="space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50/50 p-3 dark:border-indigo-800 dark:bg-indigo-950/30"
        @submit.prevent="submitAdd()"
      >
        <div class="flex flex-wrap gap-2">
          <input v-model="addForm.topic" class="input min-w-0 flex-1" :placeholder="t('ui.examDashboard.topicPlaceholder')" :aria-label="t('ui.draft.topic')" />
          <input v-model="addForm.date" type="date" class="input !w-auto" :min="today" :max="maxStudyDate" :aria-label="t('ui.examDashboard.dateOptional')" :title="t('ui.examDashboard.dateOptional')" />
          <button class="btn btn-primary !min-h-11 !px-4 text-sm" type="submit" :disabled="addBusy">{{ t('ui.add.submit') }}</button>
        </div>
        <p v-if="!addError && !addForm.date" class="text-xs text-slate-600 dark:text-slate-300">{{ t('ui.examDashboard.dateOptionalHint') }}</p>
        <p v-if="!hasFreeDate && !addError" class="text-xs text-amber-700 dark:text-amber-300">{{ t('ui.examDashboard.noFreeSlot') }}</p>
        <p v-if="addError" class="text-xs font-medium text-rose-600 dark:text-rose-300" role="alert">{{ addError }}</p>
      </form>
    </section>

    <TaskBookCard scope="exam" :exam-id="exam.id" />
  </div>
</template>
