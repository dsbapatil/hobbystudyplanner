<script setup lang="ts">
import type { DraftStudyItem, SyllabusDraft } from '#shared/types/planner'
import { addDays } from '#shared/utils/dates'
import { distributeTopics, splitTopicsText } from '#shared/utils/exam-plan'
import { sanitizeDraft } from '#shared/utils/surface'

const { t } = useI18n()
const { snapshot, surface, profile, today, saveExam, dispatch } = usePlanner()

const form = reactive({ subject: '', title: '', examDate: '', topicsText: '', quickTopic: '' })
const rows = ref<DraftStudyItem[]>([])
const showBulkPaste = ref(false)
const saving = ref(false)
const error = ref('')

// An agent-provided draft (already sanitised by the resolver) pre-fills the form.
const agentDraft = computed(() => surface.value?.activePayload?.syllabusDraft)
watch(
  agentDraft,
  (d?: SyllabusDraft) => {
    if (!d) return
    form.subject = d.subject
    form.title = d.title
    form.examDate = d.examDate
    rows.value = d.items.map((i) => ({ ...i }))
  },
  { immediate: true }
)

const subjectOptions = computed(() => profile.value?.subjects ?? [])
const draft = computed<SyllabusDraft>(() => ({ subject: form.subject, title: form.title, examDate: form.examDate, items: rows.value }))
const examDateValid = computed(() => !!form.examDate && form.examDate >= today.value)

// Rows whose chosen date breaks a rule (past, full, weekend/vacation, on/after exam day).
const invalidRows = computed(() => {
  if (!snapshot.value || !examDateValid.value) return new Set<number>()
  const clean = sanitizeDraft(draft.value, snapshot.value)
  return new Set(rows.value.flatMap((r, i) => (r.scheduledDate && !clean.items[i]?.scheduledDate ? [i] : [])))
})
const canSave = computed(
  () => !!form.subject.trim() && !!form.title.trim() && examDateValid.value && rows.value.some((r) => r.scheduledDate) && !saving.value
)

function addQuickTopic() {
  const topic = form.quickTopic.trim()
  if (!topic) return
  rows.value.push({ topicOrSection: topic, scheduledDate: null })
  form.quickTopic = ''
  if (snapshot.value && examDateValid.value) spreadExisting()
}

function spreadExisting() {
  error.value = ''
  if (!snapshot.value || !examDateValid.value) {
    error.value = t('ui.draft.needDate')
    return
  }
  const topics = rows.value.map((r) => r.topicOrSection.trim()).filter(Boolean)
  if (topics.length === 0) return
  const result = distributeTopics(topics, { subject: form.subject.trim(), title: form.title.trim(), examDate: form.examDate }, snapshot.value)
  rows.value = result.items
}

function spread() {
  error.value = ''
  if (!snapshot.value || !examDateValid.value) {
    error.value = t('ui.draft.needDate')
    return
  }
  const topics = splitTopicsText(form.topicsText)
  if (topics.length === 0) return
  const combined = [...rows.value.map((r) => r.topicOrSection.trim()).filter(Boolean), ...topics]
  const result = distributeTopics(combined, { subject: form.subject.trim(), title: form.title.trim(), examDate: form.examDate }, snapshot.value)
  rows.value = result.items
  form.topicsText = ''
  showBulkPaste.value = false
}

function addRow() {
  rows.value.push({ topicOrSection: '', scheduledDate: null })
}

async function save() {
  saving.value = true
  const items = rows.value.filter((r) => r.topicOrSection.trim()).map((r) => ({ topicOrSection: r.topicOrSection.trim(), scheduledDate: r.scheduledDate }))
  await saveExam({ subject: form.subject.trim(), title: form.title.trim(), examDate: form.examDate, items })
  saving.value = false
}
</script>

<template>
  <section class="card space-y-3">
    <h2 class="text-lg font-bold">{{ t('ui.draft.title') }}</h2>

    <div class="grid gap-2 sm:grid-cols-2">
      <input v-model="form.subject" class="input" list="draft-subjects" :placeholder="t('ui.draft.subject')" />
      <datalist id="draft-subjects"><option v-for="s in subjectOptions" :key="s" :value="s" /></datalist>
      <input v-model="form.title" class="input" :placeholder="t('ui.draft.examTitle')" />
      <input v-model="form.examDate" type="date" class="input sm:col-span-2" :min="addDays(today || '2000-01-01', 1)" :aria-label="t('ui.draft.examDate')" />
    </div>

    <div v-if="!agentDraft" class="space-y-2">
      <div class="flex gap-2">
        <input
          v-model="form.quickTopic"
          class="input"
          :placeholder="t('ui.draft.quickTopicPlaceholder')"
          @keydown.enter.prevent="addQuickTopic"
        />
        <button class="btn btn-primary shrink-0" type="button" :disabled="!form.quickTopic.trim()" @click="addQuickTopic">
          {{ t('ui.draft.addRow') }}
        </button>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <button class="btn btn-soft !min-h-9 text-xs" type="button" @click="showBulkPaste = !showBulkPaste">
          {{ showBulkPaste ? t('ui.cancel') : t('ui.draft.bulkPaste') }}
        </button>
        <button
          v-if="rows.length > 0"
          class="btn btn-soft !min-h-9 text-xs"
          type="button"
          @click="spreadExisting"
        >
          {{ t('ui.draft.spread') }}
        </button>
      </div>
      <div v-if="showBulkPaste" class="space-y-2 rounded-2xl bg-slate-50 p-3 dark:bg-slate-900/40">
        <textarea v-model="form.topicsText" class="input min-h-24" :placeholder="t('ui.draft.topicsPlaceholder')" />
        <button class="btn btn-soft w-full" type="button" @click="spread">{{ t('ui.draft.spread') }}</button>
      </div>
    </div>

    <p v-if="error" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ error }}</p>

    <ul v-if="rows.length > 0" class="space-y-2">
      <li v-for="(row, i) in rows" :key="i" class="rounded-2xl bg-slate-50 p-2 dark:bg-slate-900/40">
        <div class="flex gap-2">
          <input v-model="row.topicOrSection" class="input" :aria-label="t('ui.draft.topic')" />
          <button class="btn btn-danger !px-3" :aria-label="t('ui.remove')" @click="rows.splice(i, 1)">✕</button>
        </div>
        <div class="mt-2 flex flex-wrap items-center gap-2">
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
    <button v-if="rows.length > 0 || agentDraft" class="btn btn-soft w-full" type="button" @click="addRow">{{ t('ui.draft.addRow') }}</button>

    <div class="flex gap-2">
      <button class="btn btn-soft flex-1" @click="dispatch({ source: 'human', type: 'draft_dismissed' })">{{ t('ui.cancel') }}</button>
      <button class="btn btn-primary flex-1" :disabled="!canSave" @click="save">{{ t('ui.draft.save') }}</button>
    </div>
  </section>
</template>
