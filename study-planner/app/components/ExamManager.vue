<script setup lang="ts">
import { addDays, daysBetween } from '#shared/utils/dates'
import { topicLines } from '#shared/utils/exam-plan'
import { colorForSubject, DEFAULT_SUBJECTS } from '#shared/utils/palette'

// ExamManager (04-components.md, 07-pages.md): "+ Add exam", one pill per exam, and the picked
// exam's ExamProgressCard (progress + exam book) right under the pills. One exam at a time.
const props = defineProps<{ selectedId?: number | null }>()
const emit = defineEmits<{ select: [examId: number | null] }>()

const { t } = useI18n()
const { snapshot, profile, today, addExam, onOpenTarget } = usePlanner()
const { formatDate } = useUiText()

const isPast = (e: { examDate: string }) => !!today.value && e.examDate < today.value
const upcoming = computed(() => [...(snapshot.value?.exams ?? [])].filter((e) => !isPast(e)).sort((a, b) => a.examDate.localeCompare(b.examDate)))
const past = computed(() => [...(snapshot.value?.exams ?? [])].filter(isPast).sort((a, b) => b.examDate.localeCompare(a.examDate)))
const showPast = ref(false)
const pills = computed(() => (showPast.value ? [...upcoming.value, ...past.value] : upcoming.value))

// The parent may own the choice (selectedId); otherwise it is kept here. Falls back to the next exam.
const ownPick = ref<number | null>(null)
const pickedId = computed(() => (props.selectedId !== undefined ? props.selectedId : ownPick.value))
const selected = computed(() => pills.value.find((e) => e.id === pickedId.value) ?? pills.value[0] ?? null)

function pick(id: number) {
  ownPick.value = id
  emit('select', id)
}

onOpenTarget('exam', ({ examId }) => {
  const id = examId ?? upcoming.value[0]?.id
  if (id == null) return
  if (past.value.some((e) => e.id === id)) showPast.value = true
  pick(id)
})

function togglePast() {
  showPast.value = !showPast.value
  if (showPast.value && upcoming.value.length === 0 && past.value[0]) pick(past.value[0].id)
}

function daysLabel(examDate: string) {
  const d = daysBetween(today.value, examDate)
  if (d < 0) return '✓'
  if (d === 0) return t('ui.examDashboard.today')
  if (d === 1) return t('ui.examDashboard.tomorrow')
  return t('ui.examDashboard.inDays', { count: d })
}

// --- Add new exam (subject, date, topics; title defaults to subject) ---
const showAdd = ref(false)
const addBusy = ref(false)
onOpenTarget('add_exam', () => (showAdd.value = true))
const addForm = reactive({ subject: '', examDate: '', topicsText: '' })
// A new exam needs at least one day to study: the planner refuses today.
const firstExamDate = computed(() => (today.value ? addDays(today.value, 1) : undefined))
const subjectSuggestions = computed(() => (profile.value?.subjects?.length ? profile.value.subjects : [...DEFAULT_SUBJECTS]))

async function submitNewExam() {
  const subject = addForm.subject.trim()
  const topics = topicLines(addForm.topicsText)
  if (!subject || !addForm.examDate || !topics.length || addBusy.value) return
  addBusy.value = true
  const ok = await addExam({
    subject,
    title: subject,
    examDate: addForm.examDate,
    color: colorForSubject(subject),
    topics
  })
  addBusy.value = false
  if (ok) {
    addForm.subject = ''
    addForm.examDate = ''
    addForm.topicsText = ''
    showAdd.value = false
  }
}
</script>

<template>
  <section class="space-y-5" v-bind="uiWidget('ExamManager')">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">{{ t('ui.exams.title') }}</h2>
      <button class="btn btn-primary !min-h-11 text-sm" type="button" @click="showAdd = !showAdd">
        {{ showAdd ? t('ui.cancel') : t('ui.assistant.addExam') }}
      </button>
    </div>

    <!-- Add Exam form -> EngineService.propose -> AgendaOptions modal -->
    <form v-if="showAdd" class="card space-y-3" @submit.prevent="submitNewExam">
      <div class="grid gap-2 sm:grid-cols-2">
        <label class="block text-xs font-semibold">
          {{ t('ui.draft.subject') }}
          <input v-model="addForm.subject" list="exam-subject-list" class="input mt-1" required />
          <datalist id="exam-subject-list">
            <option v-for="s in subjectSuggestions" :key="s" :value="s" />
          </datalist>
        </label>
        <label class="block text-xs font-semibold">
          {{ t('ui.draft.examDate') }}
          <input v-model="addForm.examDate" type="date" class="input mt-1" :min="firstExamDate" required />
        </label>
      </div>
      <label class="block text-xs font-semibold">
        {{ t('ui.draft.topics') }}
        <textarea v-model="addForm.topicsText" class="input mt-1 min-h-28 text-sm" :placeholder="t('ui.exams.topicsPlaceholder')" required />
      </label>
      <div class="flex justify-end gap-2">
        <button class="btn btn-soft !min-h-10 text-xs" type="button" @click="showAdd = false">{{ t('ui.cancel') }}</button>
        <button class="btn btn-primary !min-h-10 text-xs" type="submit" :disabled="addBusy">{{ t('ui.exams.planButton') }}</button>
      </div>
    </form>

    <!-- One pill per exam; tap one to open it below -->
    <div v-if="upcoming.length || past.length" class="flex flex-wrap items-center gap-3" role="tablist" :aria-label="t('ui.exams.title')">
      <button
        v-for="exam in pills"
        :key="exam.id"
        type="button"
        role="tab"
        :aria-selected="exam.id === selected?.id"
        class="inline-flex min-h-12 items-center gap-2 rounded-full border-2 px-4 text-sm font-bold transition"
        :class="[
          exam.id === selected?.id ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-300 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200',
          isPast(exam) ? 'opacity-70' : ''
        ]"
        @click="pick(exam.id)"
      >
        <span class="size-3 rounded-full ring-2 ring-white/70" :style="{ backgroundColor: exam.color }" />
        {{ exam.subject }} · {{ formatDate(exam.examDate) }}
        <span class="text-xs font-semibold opacity-80">({{ daysLabel(exam.examDate) }})</span>
      </button>
      <button
        v-if="past.length"
        type="button"
        class="min-h-10 rounded-full px-3 text-xs font-semibold text-slate-500 underline-offset-2 hover:underline dark:text-slate-400"
        :aria-pressed="showPast"
        @click="togglePast"
      >
        {{ showPast ? t('ui.exams.hidePast') : t('ui.exams.showPast', { count: past.length }) }}
      </button>
    </div>

    <p v-if="!selected" class="card py-8 text-center text-sm text-slate-500 dark:text-slate-400">
      {{ upcoming.length || past.length ? t('ui.examDashboard.emptyUpcoming') : t('ui.exams.empty') }}
    </p>
    <ExamProgressCard v-else :key="selected.id" :exam-id="selected.id" />
  </section>
</template>
