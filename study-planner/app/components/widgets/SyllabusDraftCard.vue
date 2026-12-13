<script setup lang="ts">
import type { DraftStudyItem, SyllabusDraft } from '#shared/types/planner'
import { addDays } from '#shared/utils/dates'
import { distributeTopics, splitTopicsText } from '#shared/utils/exam-plan'
import { sanitizeDraft } from '#shared/utils/surface'

const { t } = useI18n()
const { snapshot, surface, profile, today, saveExam, dispatch } = usePlanner()
const { formatDate } = useUiText()

const form = reactive({ subject: '', title: '', examDate: '', topicsText: '' })
const rows = ref<DraftStudyItem[]>([])
const step = ref<1 | 2 | 3>(1)
const adjustDates = ref(false)
const saving = ref(false)
const error = ref('')

// An agent-provided draft (already sanitised by the resolver) jumps straight to Step 3 review.
const agentDraft = computed(() => surface.value?.activePayload?.syllabusDraft)
watch(
  agentDraft,
  (d?: SyllabusDraft) => {
    if (!d) {
      step.value = 1
      adjustDates.value = false
      return
    }
    form.subject = d.subject
    form.title = d.title
    form.examDate = d.examDate
    rows.value = d.items.map((i) => ({ ...i }))
    step.value = 3
    adjustDates.value = d.items.some((i) => !i.scheduledDate)
  },
  { immediate: true }
)

const subjectOptions = computed(() => profile.value?.subjects ?? [])
const draft = computed<SyllabusDraft>(() => ({ subject: form.subject, title: form.title, examDate: form.examDate, items: rows.value }))
const examDateValid = computed(() => !!form.examDate && form.examDate > today.value)
const step1Ready = computed(() => !!form.subject.trim() && !!form.title.trim() && examDateValid.value)

// Rows whose chosen date breaks a rule (past, full, weekend/vacation, on/after exam day).
const invalidRows = computed(() => {
  if (!snapshot.value || !examDateValid.value) return new Set<number>()
  const clean = sanitizeDraft(draft.value, snapshot.value)
  return new Set(rows.value.flatMap((r, i) => (r.scheduledDate && !clean.items[i]?.scheduledDate ? [i] : [])))
})
const hasDateIssues = computed(() => rows.value.some((r) => !r.scheduledDate) || invalidRows.value.size > 0)
const canSave = computed(
  () => step1Ready.value && rows.value.some((r) => r.scheduledDate) && !saving.value
)

function goStep2() {
  error.value = ''
  if (!step1Ready.value) {
    error.value = t('ui.draft.needDate')
    return
  }
  step.value = 2
}

function buildPlan() {
  error.value = ''
  if (!snapshot.value || !examDateValid.value) {
    error.value = t('ui.draft.needDate')
    return
  }
  const topics = splitTopicsText(form.topicsText)
  const combined = topics.length > 0 ? topics : rows.value.map((r) => r.topicOrSection.trim()).filter(Boolean)
  if (combined.length === 0) {
    error.value = t('ui.draft.needTopics')
    return
  }
  const result = distributeTopics(combined, { subject: form.subject.trim(), title: form.title.trim(), examDate: form.examDate }, snapshot.value)
  rows.value = result.items
  adjustDates.value = result.items.some((i) => !i.scheduledDate)
  step.value = 3
}

function addRow() {
  rows.value.push({ topicOrSection: '', scheduledDate: null })
  adjustDates.value = true
}

async function save() {
  saving.value = true
  const items = rows.value.filter((r) => r.topicOrSection.trim()).map((r) => ({ topicOrSection: r.topicOrSection.trim(), scheduledDate: r.scheduledDate }))
  await saveExam({ subject: form.subject.trim(), title: form.title.trim(), examDate: form.examDate, items })
  saving.value = false
}
</script>

<template>
  <section class="card space-y-4">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-lg font-bold">{{ t('ui.draft.title') }}</h2>
      <span class="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-600 dark:bg-slate-700 dark:text-slate-300">
        {{ t('ui.draft.stepOf', { step, total: 3 }) }}
      </span>
    </div>

    <!-- Step 1: Subject, title & date -->
    <div v-if="step === 1" class="space-y-3">
      <div v-if="subjectOptions.length > 0" class="flex flex-wrap gap-1.5">
        <button
          v-for="s in subjectOptions"
          :key="s"
          type="button"
          class="rounded-full px-3 py-1.5 text-xs font-semibold transition"
          :class="form.subject === s ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200'"
          @click="form.subject = s"
        >
          {{ s }}
        </button>
      </div>
      <div class="grid gap-2 sm:grid-cols-2">
        <input v-model="form.subject" class="input" list="draft-subjects" :placeholder="t('ui.draft.subject')" />
        <datalist id="draft-subjects"><option v-for="s in subjectOptions" :key="s" :value="s" /></datalist>
        <input v-model="form.title" class="input" :placeholder="t('ui.draft.examTitle')" />
        <input v-model="form.examDate" type="date" class="input sm:col-span-2" :min="addDays(today || '2000-01-01', 1)" :aria-label="t('ui.draft.examDate')" />
      </div>
      <p v-if="error" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ error }}</p>
      <div class="flex gap-2">
        <button class="btn btn-soft flex-1" type="button" @click="dispatch({ source: 'human', type: 'draft_dismissed' })">{{ t('ui.cancel') }}</button>
        <button class="btn btn-primary flex-1" type="button" :disabled="!step1Ready" @click="goStep2">{{ t('ui.draft.next') }}</button>
      </div>
    </div>

    <!-- Step 2: Topics -->
    <div v-else-if="step === 2" class="space-y-3">
      <p class="text-sm text-slate-600 dark:text-slate-300">
        {{ form.subject }} · {{ form.title }} ({{ formatDate(form.examDate) }})
      </p>
      <textarea v-model="form.topicsText" class="input min-h-32" :placeholder="t('ui.draft.topicsPlaceholder')" />
      <p v-if="error" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ error }}</p>
      <div class="flex gap-2">
        <button class="btn btn-soft flex-1" type="button" @click="step = 1">{{ t('ui.draft.back') }}</button>
        <button class="btn btn-primary flex-1" type="button" :disabled="!form.topicsText.trim() && rows.length === 0" @click="buildPlan">
          {{ t('ui.draft.buildPlan') }}
        </button>
      </div>
    </div>

    <!-- Step 3: Review & Save -->
    <div v-else class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-50 px-3 py-2 text-sm dark:bg-slate-900/40">
        <span class="font-semibold">{{ form.subject }}: {{ form.title }}</span>
        <span class="text-xs text-slate-500 dark:text-slate-400">{{ formatDate(form.examDate) }}</span>
      </div>

      <ul v-if="rows.length > 0" class="space-y-2">
        <li v-for="(row, i) in rows" :key="i" class="rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/40">
          <div class="flex items-center justify-between gap-2">
            <input v-if="adjustDates" v-model="row.topicOrSection" class="input" :aria-label="t('ui.draft.topic')" />
            <div v-else class="min-w-0 flex-1">
              <p class="truncate text-sm font-semibold">{{ row.topicOrSection }}</p>
              <p class="text-xs text-slate-500 dark:text-slate-400">
                {{ row.scheduledDate ? formatDate(row.scheduledDate) : t('ui.draft.needsDate') }}
              </p>
            </div>
            <button class="btn btn-danger !px-3" type="button" :aria-label="t('ui.remove')" @click="rows.splice(i, 1)">✕</button>
          </div>
          <div v-if="adjustDates || !row.scheduledDate || invalidRows.has(i)" class="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="date"
              class="input !w-auto"
              :value="row.scheduledDate ?? ''"
              :min="today"
              :max="form.examDate ? addDays(form.examDate, -1) : undefined"
              :aria-label="t('ui.draft.date')"
              @input="row.scheduledDate = ($event.target as HTMLInputElement).value || null"
            />
            <span v-if="!row.scheduledDate" class="text-xs font-medium text-amber-700 dark:text-amber-300">{{ t('ui.draft.needsDate') }}</span>
            <span v-else-if="invalidRows.has(i)" class="text-xs font-medium text-rose-600 dark:text-rose-300">{{ t('ui.draft.doesntFit') }}</span>
          </div>
        </li>
      </ul>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <button class="btn btn-soft !min-h-11 text-xs" type="button" @click="adjustDates = !adjustDates">
          {{ adjustDates ? t('ui.draft.doneAdjusting') : t('ui.draft.adjustDates') }}
        </button>
        <button v-if="adjustDates" class="btn btn-soft !min-h-11 text-xs" type="button" @click="addRow">{{ t('ui.draft.addRow') }}</button>
      </div>

      <p v-if="hasDateIssues && !adjustDates" class="text-xs font-medium text-amber-700 dark:text-amber-300">
        {{ t('ui.draft.needsDate') }}
      </p>

      <div class="flex gap-2">
        <button class="btn btn-soft flex-1" type="button" @click="agentDraft ? dispatch({ source: 'human', type: 'draft_dismissed' }) : (step = 2)">
          {{ agentDraft ? t('ui.cancel') : t('ui.draft.back') }}
        </button>
        <button class="btn btn-primary flex-1" type="button" :disabled="!canSave" @click="save">{{ t('ui.draft.save') }}</button>
      </div>
    </div>
  </section>
</template>
