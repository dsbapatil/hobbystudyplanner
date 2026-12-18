<script setup lang="ts">
import { daysBetween } from '#shared/utils/dates'
import { topicLines } from '#shared/utils/exam-plan'
import { colorForSubject, DEFAULT_SUBJECTS } from '#shared/utils/palette'
import { isStudyTopic } from '#shared/utils/workload'

// Layout-agnostic ExamManager component (04-components.md, 07-pages.md):
// lists exams with time/subject filters, adds new exams (through EngineService.propose -> AgendaOptions modal),
// edits/deletes exams, and emits `select` so ExamProgressCard can sit beside it.
const props = defineProps<{ selectedId?: number | null }>()
const emit = defineEmits<{ select: [examId: number | null] }>()

const { t } = useI18n()
const { snapshot, profile, today, addExam, updateExam, setExamScope, removeExam } = usePlanner()
const { formatDate } = useUiText()

const allExams = computed(() => snapshot.value?.exams ?? [])
type TimeFilter = 'upcoming' | 'past' | 'all'
const timeFilter = ref<TimeFilter>('upcoming')
const subjectFilter = ref('')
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

const exams = computed(() => {
  const list = bySubject.value.filter((e) => timeFilter.value === 'all' || (timeFilter.value === 'past') === isPast(e))
  return [...list].sort((a, b) => (timeFilter.value === 'past' ? b.examDate.localeCompare(a.examDate) : a.examDate.localeCompare(b.examDate)))
})

// Keep the side-by-side ExamProgressCard in sync with the filters: when the selected exam is
// filtered out (e.g. another subject pill is tapped), select the first visible exam instead.
watch([subjectFilter, timeFilter], () => {
  if (props.selectedId != null && exams.value.some((e) => e.id === props.selectedId)) return
  emit('select', exams.value[0]?.id ?? null)
})

function stats(exam: { id: number; examDate: string }) {
  const items = (snapshot.value?.items ?? []).filter((i) => i.examId === exam.id && isStudyTopic(i))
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

// --- Add new exam (simplified: subject, date, topics; title defaults to subject) ---
const showAdd = ref(false)
const addBusy = ref(false)
const addForm = reactive({ subject: '', examDate: '', topicsText: '' })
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

// --- Inline edit / scope / delete ---
const editingId = ref<number | null>(null)
const editForm = reactive({ title: '', subject: '', color: '#6366f1', examDate: '' })
const scopeExamId = ref<number | null>(null)
const scopeTopics = ref<string[]>([])
const newScopeTopic = ref('')
const busyId = ref<number | null>(null)
const HEX_RE = /^#[0-9a-fA-F]{6}$/

function startEdit(e: { id: number; title: string; subject: string; color: string; examDate: string }) {
  scopeExamId.value = null
  editingId.value = e.id
  Object.assign(editForm, { title: e.title, subject: e.subject, color: e.color, examDate: e.examDate })
}

function doneTopicsFor(examId: number): string[] {
  return (snapshot.value?.items ?? [])
    .filter((i) => i.examId === examId && i.kind === 'exam_prep' && isStudyTopic(i) && i.status === 'done')
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id)
    .map((i) => i.topicOrSection)
}

function startScopeEdit(examId: number) {
  editingId.value = null
  if (scopeExamId.value === examId) {
    scopeExamId.value = null
    return
  }
  scopeExamId.value = examId
  newScopeTopic.value = ''
  scopeTopics.value = (snapshot.value?.items ?? [])
    .filter((i) => i.examId === examId && i.kind === 'exam_prep' && isStudyTopic(i) && i.status !== 'done')
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id)
    .map((i) => i.topicOrSection)
}

function addScopeTopic() {
  const val = newScopeTopic.value.trim()
  if (!val) return
  scopeTopics.value.push(val)
  newScopeTopic.value = ''
}

function moveScopeTopic(idx: number, delta: -1 | 1) {
  const target = idx + delta
  if (target < 0 || target >= scopeTopics.value.length) return
  const item = scopeTopics.value[idx]!
  scopeTopics.value.splice(idx, 1)
  scopeTopics.value.splice(target, 0, item)
}

function removeScopeTopic(idx: number) {
  scopeTopics.value.splice(idx, 1)
}

async function saveScope(examId: number) {
  if (busyId.value === examId) return
  if (newScopeTopic.value.trim()) addScopeTopic()
  const topics = scopeTopics.value.map((s) => s.trim()).filter(Boolean)
  busyId.value = examId
  const ok = await setExamScope(examId, topics)
  busyId.value = null
  if (ok) scopeExamId.value = null
}

async function saveEdit(id: number) {
  const orig = allExams.value.find((x) => x.id === id)
  if (!orig || busyId.value === id) return
  busyId.value = id
  const ok = await updateExam(id, {
    title: editForm.title.trim() && editForm.title.trim() !== orig.title ? editForm.title.trim() : undefined,
    subject: editForm.subject.trim() && editForm.subject.trim() !== orig.subject ? editForm.subject.trim() : undefined,
    color: HEX_RE.test(editForm.color) && editForm.color.toLowerCase() !== orig.color.toLowerCase() ? editForm.color : undefined,
    examDate: editForm.examDate && editForm.examDate !== orig.examDate ? editForm.examDate : undefined
  })
  busyId.value = null
  if (ok) editingId.value = null
}

async function deleteExam(id: number) {
  if (!window.confirm(t('ui.exams.confirmDelete'))) return
  busyId.value = id
  const ok = await removeExam(id)
  busyId.value = null
  if (ok && props.selectedId === id) emit('select', null)
}

const chip = 'min-h-10 rounded-full border px-3.5 text-xs font-semibold transition'
const chipOn = 'border-indigo-600 bg-indigo-600 text-white'
const chipOff = 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-lg font-bold">{{ t('ui.exams.title') }}</h2>
      <button class="btn btn-primary !min-h-10 text-xs" type="button" @click="showAdd = !showAdd">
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
          <input v-model="addForm.examDate" type="date" class="input mt-1" :min="today" required />
        </label>
      </div>
      <label class="block text-xs font-semibold">
        {{ t('ui.draft.topics') }}
        <textarea
          v-model="addForm.topicsText"
          class="input mt-1 min-h-28 text-sm"
          :placeholder="t('ui.exams.topicsPlaceholder')"
          required
        />
      </label>
      <div class="flex justify-end gap-2">
        <button class="btn btn-soft !min-h-10 text-xs" type="button" @click="showAdd = false">{{ t('ui.cancel') }}</button>
        <button class="btn btn-primary !min-h-10 text-xs" type="submit" :disabled="addBusy">
          {{ t('ui.exams.planButton') }}
        </button>
      </div>
    </form>

    <!-- Filters -->
    <div v-if="allExams.length > 0" class="space-y-2">
      <div class="flex flex-wrap gap-1.5">
        <button v-for="f in (['upcoming', 'past', 'all'] as const)" :key="f" type="button" :class="[chip, timeFilter === f ? chipOn : chipOff]" @click="timeFilter = f">
          {{ t(`ui.examDashboard.${f}`) }} ({{ counts[f] }})
        </button>
      </div>
      <div v-if="subjects.length > 1" class="flex flex-wrap gap-1.5">
        <button type="button" :class="[chip, !subjectFilter ? chipOn : chipOff]" @click="subjectFilter = ''">
          {{ t('ui.examDashboard.allSubjects') }}
        </button>
        <button v-for="s in subjects" :key="s.name" type="button" class="inline-flex items-center gap-1.5" :class="[chip, subjectFilter === s.name ? chipOn : chipOff]" @click="subjectFilter = subjectFilter === s.name ? '' : s.name">
          <span class="size-2.5 rounded-full" :style="{ backgroundColor: s.color }" />
          {{ s.name }}
        </button>
      </div>
    </div>

    <p v-if="exams.length === 0" class="card py-8 text-center text-sm text-slate-500 dark:text-slate-400">
      {{ t('ui.exams.empty') }}
    </p>

    <div v-else class="space-y-3">
      <article
        v-for="exam in exams"
        :key="exam.id"
        class="card space-y-2 border-l-8 transition"
        :class="[selectedId === exam.id ? 'ring-2 ring-indigo-500' : '', isPast(exam) ? 'opacity-70' : '']"
        :style="{ borderLeftColor: exam.color }"
      >
        <form v-if="editingId === exam.id" class="space-y-2" @submit.prevent="saveEdit(exam.id)">
          <input v-model="editForm.title" class="input" :aria-label="t('ui.draft.examTitle')" />
          <div class="flex gap-2">
            <input v-model="editForm.subject" class="input min-w-0 flex-1" :aria-label="t('ui.draft.subject')" />
            <input v-model="editForm.color" type="color" class="h-11 w-14 shrink-0 cursor-pointer rounded-xl border border-slate-300 bg-transparent p-1 dark:border-slate-600" :aria-label="t('ui.exams.color')" />
          </div>
          <div class="flex flex-wrap gap-2">
            <input v-model="editForm.examDate" type="date" class="input !w-auto flex-1" :min="today" :aria-label="t('ui.draft.examDate')" />
            <button class="btn btn-primary !min-h-10 text-xs" type="submit" :disabled="busyId === exam.id">{{ t('ui.save') }}</button>
            <button class="btn btn-soft !min-h-10 text-xs" type="button" @click="editingId = null">{{ t('ui.cancel') }}</button>
          </div>
        </form>

        <template v-else>
          <div class="flex items-start justify-between gap-2">
            <button type="button" class="min-w-0 flex-1 text-left" @click="emit('select', selectedId === exam.id ? null : exam.id)">
              <p class="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {{ exam.subject }} · {{ formatDate(exam.examDate) }}
              </p>
              <h3 class="truncate text-base font-bold">{{ exam.title }}</h3>
            </button>
            <span class="shrink-0 rounded-full px-2.5 py-1 text-xs font-bold" :class="badge(exam).cls">{{ badge(exam).text }}</span>
          </div>

          <div class="space-y-1">
            <div class="flex items-center justify-between text-xs font-semibold">
              <span>{{ t('ui.examDashboard.progress', { done: stats(exam).done, total: stats(exam).total }) }}</span>
              <span class="tabular-nums">{{ stats(exam).percent }}%</span>
            </div>
            <div class="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
              <div class="h-full rounded-full transition-all duration-500" :style="{ width: `${stats(exam).percent}%`, backgroundColor: exam.color }" />
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-end gap-1.5 pt-1">
            <button
              v-if="!isPast(exam)"
              class="btn btn-soft !min-h-9 !px-3 text-xs"
              type="button"
              @click="startScopeEdit(exam.id)"
            >
              {{ t('ui.exams.editTopics') }}
            </button>
            <button class="btn btn-soft !min-h-9 !px-2.5 text-xs" type="button" :aria-label="t('ui.exams.manage')" @click="startEdit(exam)">✎</button>
            <button class="btn btn-danger !min-h-9 !px-2.5 text-xs" type="button" :disabled="busyId === exam.id" :aria-label="t('ui.remove')" @click="deleteExam(exam.id)">✕</button>
          </div>

          <!-- Inline scope editor (add / rename / reorder / remove unfinished topics -> propose -> schedule) -->
          <div v-if="scopeExamId === exam.id" class="mt-2 space-y-2 rounded-2xl bg-slate-50 p-3 dark:bg-slate-800/70">
            <div v-if="doneTopicsFor(exam.id).length > 0" class="flex flex-wrap gap-1.5">
              <span
                v-for="dt in doneTopicsFor(exam.id)"
                :key="dt"
                class="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
              >
                ✓ {{ dt }}
              </span>
            </div>

            <ul v-if="scopeTopics.length > 0" class="space-y-1.5">
              <li v-for="(_, idx) in scopeTopics" :key="idx" class="flex items-center gap-1.5">
                <input
                  v-model="scopeTopics[idx]"
                  class="input !min-h-9 min-w-0 flex-1 text-sm"
                  :aria-label="t('ui.draft.topics')"
                />
                <button
                  type="button"
                  class="btn btn-soft !min-h-9 !px-2 text-xs"
                  :disabled="idx === 0"
                  :aria-label="t('ui.exams.moveUp')"
                  @click="moveScopeTopic(idx, -1)"
                >
                  ↑
                </button>
                <button
                  type="button"
                  class="btn btn-soft !min-h-9 !px-2 text-xs"
                  :disabled="idx === scopeTopics.length - 1"
                  :aria-label="t('ui.exams.moveDown')"
                  @click="moveScopeTopic(idx, 1)"
                >
                  ↓
                </button>
                <button
                  type="button"
                  class="btn btn-danger !min-h-9 !px-2 text-xs"
                  :aria-label="t('ui.remove')"
                  @click="removeScopeTopic(idx)"
                >
                  ✕
                </button>
              </li>
            </ul>
            <p v-else class="text-xs italic text-slate-400">{{ t('ui.exams.noTopicsLeft') }}</p>

            <div class="flex gap-1.5">
              <input
                v-model="newScopeTopic"
                class="input !min-h-9 min-w-0 flex-1 text-sm"
                :placeholder="t('ui.exams.addTopicPlaceholder')"
                @keydown.enter.prevent="addScopeTopic"
              />
              <button
                type="button"
                class="btn btn-soft !min-h-9 shrink-0 !px-3 text-xs"
                :disabled="!newScopeTopic.trim()"
                @click="addScopeTopic"
              >
                +
              </button>
            </div>

            <div class="flex justify-end gap-2 pt-1">
              <button class="btn btn-soft !min-h-9 text-xs" type="button" @click="scopeExamId = null">{{ t('ui.cancel') }}</button>
              <button class="btn btn-primary !min-h-9 text-xs" type="button" :disabled="busyId === exam.id" @click="saveScope(exam.id)">
                {{ t('ui.exams.replanTopics') }}
              </button>
            </div>
          </div>
        </template>
      </article>
    </div>
  </section>
</template>
