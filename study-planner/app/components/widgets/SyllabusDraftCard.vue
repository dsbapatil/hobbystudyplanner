<script setup lang="ts">
import type { DisplacedMove, DraftStudyItem, SyllabusDraft } from '#shared/types/planner'
import { addDays } from '#shared/utils/dates'
import { isRevisionName, planWithRevision } from '#shared/utils/exam-plan'
import { colorForSubject } from '#shared/utils/palette'
import { sanitizeDraft } from '#shared/utils/surface'

const { t, locale } = useI18n()
const { snapshot, surface, today, saveExam, dispatch } = usePlanner()
const { formatDate } = useUiText()
const form = reactive({ subject: '', title: '', examDate: '' })
const DEFAULT_MINUTES = 45
const api = useApi()
const topics = ref<Array<{ name: string }>>([])
const estimating = ref(false)
const planSummary = ref<string | null>(null)
// Other exam prep that moves off the revision day when this exam is saved.
const displaced = ref<DisplacedMove[]>([])
const activeMoves = computed(() => {
  const rev = rows.value.find((r) => isRevisionName(r.topicOrSection) && r.scheduledDate)
  return displaced.value.filter((m) => m.reason === 'regroup' || m.fromDate === rev?.scheduledDate)
})
const newTopic = ref('')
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
    displaced.value = d.displaced ?? []
    topics.value = []
    newTopic.value = ''
    planSummary.value = null
    step.value = 3
    adjustDates.value = d.items.some((i) => !i.scheduledDate)
  },
  { immediate: true }
)

const draft = computed<SyllabusDraft>(() => ({ subject: form.subject, title: form.title, examDate: form.examDate, items: rows.value }))
const examDateValid = computed(() => !!form.examDate && form.examDate > today.value)
const step1Ready = computed(() => !!form.title.trim() && examDateValid.value)

// Rows whose chosen date breaks a rule (past, full, weekend/vacation, on/after exam day).
const invalidRows = computed(() => {
  if (!snapshot.value || !examDateValid.value) return new Set<number>()
  const clean = sanitizeDraft(draft.value, snapshot.value)
  return new Set(rows.value.flatMap((r, i) => (r.scheduledDate && !clean.items[i]?.scheduledDate ? [i] : [])))
})
const topicsByDate = computed(() => {
  const out: Record<string, Array<{ name: string; minutes: number }>> = {}
  for (const r of rows.value)
    if (r.scheduledDate && r.topicOrSection.trim()) (out[r.scheduledDate] ??= []).push({ name: r.topicOrSection.trim(), minutes: r.estMinutes ?? DEFAULT_MINUTES })
  return out
})
const previewColor = computed(() => (form.subject.trim() ? colorForSubject(form.subject.trim()) : undefined))
const selectedDate = ref<string | null>(null)
function chipLabel(date: string): string {
  return new Intl.DateTimeFormat(locale.value, { weekday: 'short', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}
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

function addTopic() {
  const v = newTopic.value.trim()
  if (!v) return
  topics.value.push({ name: v })
  newTopic.value = ''
}

async function buildPlan() {
  error.value = ''
  if (!snapshot.value || !examDateValid.value) {
    error.value = t('ui.draft.needDate')
    return
  }
  addTopic()
  if (topics.value.length === 0) {
    error.value = t('ui.draft.needTopics')
    return
  }
  // Student-created exams use the exam name as subject (colour is auto from it).
  form.subject = form.title.trim()
  const exam = { subject: form.subject, title: form.title.trim(), examDate: form.examDate }
  estimating.value = true
  let result: SyllabusDraft
  planSummary.value = null
  try {
    // Minutes are never asked of the student; the AI estimates them all.
    const res = await api.planExam(
      exam.title,
      exam.examDate,
      today.value,
      topics.value.map((x) => ({ name: x.name }))
    )
    result = { ...exam, items: res.draft.items, displaced: res.draft.displaced }
    planSummary.value = res.source === 'fallback' ? null : res.summary
  } catch {
    // Never leave the student stuck: plan locally with the default minutes.
    result = planWithRevision(topics.value.map((x) => ({ name: x.name, estMinutes: DEFAULT_MINUTES })), exam, snapshot.value, locale.value)
  } finally {
    estimating.value = false
  }
  rows.value = result.items.map((i) => ({ ...i, estMinutes: i.estMinutes ?? DEFAULT_MINUTES }))
  displaced.value = result.displaced ?? []
  adjustDates.value = result.items.some((i) => !i.scheduledDate)
  step.value = 3
}

function addRow() {
  rows.value.push({ topicOrSection: '', scheduledDate: null, estMinutes: DEFAULT_MINUTES })
  adjustDates.value = true
}

async function save() {
  saving.value = true
  const items = rows.value.filter((r) => r.topicOrSection.trim()).map((r) => ({ topicOrSection: r.topicOrSection.trim(), scheduledDate: r.scheduledDate, estMinutes: r.estMinutes ?? DEFAULT_MINUTES }))
  await saveExam({ subject: form.subject.trim(), title: form.title.trim(), examDate: form.examDate, items, ...(activeMoves.value.length ? { moves: activeMoves.value.map((m) => ({ itemId: m.itemId, toDate: m.toDate })) } : {}) })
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

    <!-- Step 1: Name & date -->
    <div v-if="step === 1" class="space-y-3">
      <input v-model="form.title" class="input" :placeholder="t('ui.draft.examTitle')" :aria-label="t('ui.draft.examTitle')" />
      <label class="block space-y-1 text-xs font-semibold">
        {{ t('ui.draft.examDate') }}
        <input v-model="form.examDate" type="date" class="input" :min="addDays(today || '2000-01-01', 1)" />
      </label>
      <p v-if="error" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ error }}</p>
      <div class="flex gap-2">
        <button class="btn btn-soft flex-1" type="button" @click="dispatch({ source: 'human', type: 'draft_dismissed' })">{{ t('ui.cancel') }}</button>
        <button class="btn btn-primary flex-1" type="button" :disabled="!step1Ready" @click="goStep2">{{ t('ui.draft.next') }}</button>
      </div>
    </div>

    <!-- Step 2: Topics, one at a time -->
    <div v-else-if="step === 2" class="space-y-3">
      <p class="text-sm text-slate-600 dark:text-slate-300">{{ form.title }} ({{ formatDate(form.examDate) }})</p>
      <form class="flex gap-2" @submit.prevent="addTopic">
        <input v-model="newTopic" class="input min-w-0 flex-1" :placeholder="t('ui.draft.topicInput')" :aria-label="t('ui.draft.topic')" />
        <button class="btn btn-soft shrink-0" type="submit" :disabled="!newTopic.trim()">{{ t('ui.draft.addTopic') }}</button>
      </form>
      <ul v-if="topics.length > 0" class="space-y-2">
        <li v-for="(topic, i) in topics" :key="i" class="flex items-center justify-between gap-2 rounded-2xl bg-slate-50 px-3 py-2 dark:bg-slate-900/40">
          <p class="min-w-0 flex-1 truncate text-sm font-semibold">{{ topic.name }}</p>
          <button class="btn btn-danger !px-3" type="button" :aria-label="t('ui.remove')" :disabled="estimating" @click="topics.splice(i, 1)">✕</button>
        </li>
      </ul>
      <p v-else class="text-xs text-slate-500 dark:text-slate-400">{{ t('ui.draft.noTopicsYet') }}</p>
      <p v-if="estimating" class="text-sm font-medium text-indigo-700 dark:text-indigo-300" role="status">{{ t('ui.draft.planning') }}</p>
      <p v-if="error" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ error }}</p>
      <div class="flex gap-2">
        <button class="btn btn-soft flex-1" type="button" :disabled="estimating" @click="step = 1">{{ t('ui.draft.back') }}</button>
        <button class="btn btn-primary flex-1" type="button" :disabled="estimating || (topics.length === 0 && !newTopic.trim())" @click="buildPlan">
          {{ estimating ? t('ui.draft.planningShort') : t('ui.draft.buildPlan') }}
        </button>
      </div>
    </div>

    <!-- Step 3: Review & Save -->
    <div v-else class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-50 px-3 py-2 text-sm dark:bg-slate-900/40">
        <span class="font-semibold">{{ form.subject }}: {{ form.title }}</span>
        <span class="text-xs text-slate-500 dark:text-slate-400">{{ formatDate(form.examDate) }}</span>
      </div>

      <div class="flex items-start gap-3 rounded-2xl border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-900 dark:border-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-100" role="note">
        <span class="text-xl leading-none" aria-hidden="true">💡</span>
        <div class="space-y-1">
          <p v-if="planSummary" class="font-semibold">{{ planSummary }}</p>
          <p v-for="m in activeMoves" :key="m.itemId">{{ t('ui.draft.movesTo', { topic: m.topic, date: formatDate(m.toDate) }) }}</p>
          <p>{{ t('ui.draft.datesExplain') }}</p>
        </div>
      </div>

      <ExamDatesPreview v-if="examDateValid" v-model:selected="selectedDate" :exam-date="form.examDate" :topics-by-date="topicsByDate" :color="previewColor" />

      <ul v-if="rows.length > 0" class="space-y-2">
        <li
          v-for="(row, i) in rows"
          :key="i"
          class="rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/40"
          :class="row.scheduledDate && row.scheduledDate === selectedDate ? 'ring-2 ring-indigo-500' : ''"
        >
          <div class="flex items-center gap-3">
            <button
              type="button"
              class="flex size-14 shrink-0 flex-col items-center justify-center rounded-2xl text-white"
              :class="row.scheduledDate ? '' : 'bg-amber-500'"
              :style="row.scheduledDate ? { backgroundColor: previewColor || '#6366f1' } : undefined"
              :aria-label="row.scheduledDate ? formatDate(row.scheduledDate) : t('ui.draft.needsDate')"
              @click="selectedDate = row.scheduledDate && selectedDate !== row.scheduledDate ? row.scheduledDate : null"
            >
              <template v-if="row.scheduledDate">
                <span class="text-xl font-extrabold leading-none">{{ Number(row.scheduledDate.slice(8)) }}</span>
                <span class="text-[10px] font-bold uppercase leading-tight">{{ chipLabel(row.scheduledDate) }}</span>
              </template>
              <span v-else class="text-lg font-extrabold">?</span>
            </button>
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
        <button class="btn btn-soft flex-1" type="button" @click="agentDraft ? (useApi().proposalRejected('plan_exam'), dispatch({ source: 'human', type: 'draft_dismissed' })) : (step = 2)">
          {{ agentDraft ? t('ui.cancel') : t('ui.draft.back') }}
        </button>
        <button class="btn btn-primary flex-1" type="button" :disabled="!canSave" @click="save">{{ t('ui.draft.save') }}</button>
      </div>
    </div>
  </section>
</template>
