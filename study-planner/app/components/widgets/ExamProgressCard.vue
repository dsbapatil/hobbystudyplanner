<script setup lang="ts">
import type { Exam, StudyItem } from '#shared/types/planner'
import { addDays, daysBetween } from '#shared/utils/dates'
import { notePreviewText } from '#shared/utils/notes'
import { checkPlacement } from '#shared/utils/rules'
import { findFirstFreeDate } from '#shared/utils/slots'

const props = defineProps<{
  exam: Exam
  items: StudyItem[]
  today: string
}>()

const { t } = useI18n()
const { snapshot, toggleDone, addItem, updateItem, removeItem, openTaskBook } = usePlanner()
const { formatDate, tt } = useUiText()

const expanded = ref(true)

const total = computed(() => props.items.length)
const doneCount = computed(() => props.items.filter((i) => i.status === 'done').length)
const overdueCount = computed(() =>
  props.items.filter((i) => i.status === 'pending' && (i.scheduledDate < props.today || i.scheduledDate >= props.exam.examDate)).length
)
const notesCount = computed(() => props.items.filter((i) => (i.notes ?? '').trim().length > 0).length)
const percent = computed(() => (total.value === 0 ? 0 : Math.round((doneCount.value / total.value) * 100)))
const daysLeft = computed(() => (props.today ? daysBetween(props.today, props.exam.examDate) : 0))
const maxStudyDate = computed(() => addDays(props.exam.examDate, -1))

const sortedItems = computed(() => [...props.items].sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id))

// ----- Add topic to exam scope -----
const showAdd = ref(false)
const addForm = reactive({ topic: '', date: '', notes: '' })
const addError = ref('')
const addDayFull = ref(false)
const addBusy = ref(false)

const suggestedFreeDate = computed(() =>
  snapshot.value ? findFirstFreeDate({ category: 'exam_prep', examId: props.exam.id }, snapshot.value) : null
)

function defaultAddDate() {
  if (suggestedFreeDate.value) return suggestedFreeDate.value
  if (props.today && props.today < props.exam.examDate) return props.today
  return maxStudyDate.value
}

function toggleAdd() {
  showAdd.value = !showAdd.value
  if (showAdd.value) {
    expanded.value = true
    addForm.topic = ''
    addForm.notes = ''
    addForm.date = defaultAddDate()
    addError.value = ''
    addDayFull.value = false
  }
}

async function submitAdd(overrideCap = false) {
  if (!snapshot.value || addBusy.value) return
  addError.value = ''
  addDayFull.value = false
  const topic = addForm.topic.trim()
  if (!topic || !addForm.date) {
    addError.value = t('ui.add.fillAll')
    return
  }
  const check = checkPlacement({ category: 'exam_prep', examId: props.exam.id }, addForm.date, snapshot.value)
  if (!check.ok && !(check.error === 'day_full' && overrideCap)) {
    addError.value = tt(check.message)
    addDayFull.value = check.error === 'day_full'
    return
  }
  addBusy.value = true
  const ok = await addItem({
    scheduledDate: addForm.date,
    subject: props.exam.subject,
    category: 'exam_prep',
    topicOrSection: topic,
    examId: props.exam.id,
    notes: addForm.notes.trim() || undefined,
    overrideCap
  })
  addBusy.value = false
  if (ok) {
    addForm.topic = ''
    addForm.notes = ''
    addForm.date = defaultAddDate()
  }
}

// ----- Edit / remove topic in exam scope -----
const editingId = ref<number | null>(null)
const editForm = reactive({ topic: '', date: '', examId: 0 })
const editMaxDate = computed(() => {
  const ex = snapshot.value?.exams.find((e) => e.id === editForm.examId)
  return addDays(ex?.examDate ?? props.exam.examDate, -1)
})
const editError = ref('')
const editDayFull = ref(false)
const editBusy = ref(false)

function startEdit(item: StudyItem) {
  editingId.value = item.id
  editForm.topic = item.topicOrSection
  editForm.date = item.scheduledDate
  editForm.examId = item.examId ?? props.exam.id
  editError.value = ''
  editDayFull.value = false
}

function cancelEdit() {
  editingId.value = null
  editError.value = ''
  editDayFull.value = false
}

async function saveEdit(item: StudyItem, overrideCap = false) {
  if (!snapshot.value || editBusy.value) return
  editError.value = ''
  editDayFull.value = false
  const topic = editForm.topic.trim()
  if (!topic || !editForm.date) {
    editError.value = t('ui.add.fillAll')
    return
  }
  const topicChanged = topic !== item.topicOrSection
  const dateChanged = editForm.date !== item.scheduledDate
  const examChanged = editForm.examId !== (item.examId ?? props.exam.id)
  const targetExam = snapshot.value.exams.find((e) => e.id === editForm.examId)
  if (examChanged && !targetExam) return
  if (!topicChanged && !dateChanged && !examChanged) {
    cancelEdit()
    return
  }
  if (dateChanged || examChanged) {
    const check = checkPlacement({ category: examChanged ? 'exam_prep' : item.category, examId: examChanged ? editForm.examId : item.examId, itemId: item.id }, editForm.date, snapshot.value)
    if (!check.ok && !(check.error === 'day_full' && overrideCap)) {
      editError.value = tt(check.message)
      editDayFull.value = check.error === 'day_full'
      return
    }
  }
  editBusy.value = true
  const ok = await updateItem(item, {
    ...(topicChanged ? { topicOrSection: topic } : {}),
    ...(dateChanged ? { scheduledDate: editForm.date } : {}),
    ...(examChanged && targetExam ? { examId: targetExam.id, subject: targetExam.subject, category: 'exam_prep' as const } : {}),
    ...(overrideCap ? { overrideCap: true } : {})
  })
  editBusy.value = false
  if (ok) cancelEdit()
}

async function deleteTopic(item: StudyItem) {
  if (!window.confirm(t('ui.examDashboard.confirmRemoveTopic', { topic: item.topicOrSection }))) return
  if (editingId.value === item.id) cancelEdit()
  await removeItem(item)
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
        <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" @click="toggleAdd">
          {{ showAdd ? t('ui.cancel') : t('ui.examDashboard.addTopic') }}
        </button>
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
      <form
        v-if="showAdd"
        class="space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50/50 p-3 dark:border-indigo-800 dark:bg-indigo-950/30"
        @submit.prevent="submitAdd(false)"
      >
        <div class="flex flex-wrap gap-2">
          <input
            v-model="addForm.topic"
            class="input min-w-0 flex-1"
            :placeholder="t('ui.examDashboard.topicPlaceholder')"
            :aria-label="t('ui.draft.topic')"
          />
          <input
            v-model="addForm.date"
            type="date"
            class="input !w-auto"
            :min="today"
            :max="maxStudyDate"
            :aria-label="t('ui.draft.date')"
          />
        </div>
        <textarea v-model="addForm.notes" class="input min-h-16 text-sm" :placeholder="t('ui.notes.placeholder')" />
        <p v-if="!suggestedFreeDate && !addError" class="text-xs text-amber-700 dark:text-amber-300">
          {{ t('ui.examDashboard.noFreeSlot') }}
        </p>
        <p v-if="addError" class="text-xs font-medium text-rose-600 dark:text-rose-300" role="alert">{{ addError }}</p>
        <div class="flex flex-wrap items-center gap-2">
          <button class="btn btn-primary !min-h-10 !px-4 text-xs" type="submit" :disabled="addBusy">
            {{ t('ui.add.submit') }}
          </button>
          <button
            v-if="addDayFull"
            class="btn btn-soft !min-h-10 !px-3 text-xs"
            type="button"
            :disabled="addBusy"
            @click="submitAdd(true)"
          >
            {{ t('ui.examDashboard.addAnyway') }}
          </button>
          <button class="btn btn-soft !min-h-10 !px-3 text-xs" type="button" @click="showAdd = false">
            {{ t('ui.cancel') }}
          </button>
        </div>
      </form>

      <p v-if="sortedItems.length === 0" class="text-sm text-slate-500 dark:text-slate-400">{{ t('ui.examDashboard.noTopics') }}</p>
      <article
        v-for="item in sortedItems"
        :key="item.id"
        class="space-y-2 rounded-2xl bg-slate-50 p-3 dark:bg-slate-900/50"
      >
        <form v-if="editingId === item.id" class="space-y-2" @submit.prevent="saveEdit(item, false)" @keydown.esc="cancelEdit">
          <div class="flex flex-wrap gap-2">
            <input
              v-model="editForm.topic"
              class="input min-w-0 flex-1"
              :aria-label="t('ui.draft.topic')"
            />
            <input
              v-model="editForm.date"
              type="date"
              class="input !w-auto"
              :max="editMaxDate"
              :aria-label="t('ui.draft.date')"
            />
          </div>
          <label v-if="(snapshot?.exams.length ?? 0) > 1" class="block text-xs font-semibold">
            {{ t('ui.examDashboard.moveToExam') }}
            <select v-model="editForm.examId" class="input mt-1">
              <option v-for="e in snapshot?.exams ?? []" :key="e.id" :value="e.id">{{ e.subject }}: {{ e.title }} ({{ formatDate(e.examDate) }})</option>
            </select>
          </label>
          <p v-if="editError" class="text-xs font-medium text-rose-600 dark:text-rose-300" role="alert">{{ editError }}</p>
          <div class="flex flex-wrap items-center gap-2">
            <button class="btn btn-primary !min-h-10 !px-4 text-xs" type="submit" :disabled="editBusy">
              {{ t('ui.save') }}
            </button>
            <button
              v-if="editDayFull"
              class="btn btn-soft !min-h-10 !px-3 text-xs"
              type="button"
              :disabled="editBusy"
              @click="saveEdit(item, true)"
            >
              {{ t('ui.examDashboard.saveAnyway') }}
            </button>
            <button class="btn btn-soft !min-h-10 !px-3 text-xs" type="button" @click="cancelEdit">
              {{ t('ui.cancel') }}
            </button>
          </div>
        </form>

        <div v-else class="flex items-center gap-2 sm:gap-3">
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
          <button
            class="btn btn-soft !min-h-11 !px-3 text-xs"
            type="button"
            :aria-label="t('ui.examDashboard.editTopic')"
            :title="t('ui.examDashboard.editTopic')"
            @click="startEdit(item)"
          >
            ✎
          </button>
          <button
            class="btn btn-danger !min-h-11 !px-3 text-xs"
            type="button"
            :aria-label="t('ui.remove')"
            :title="t('ui.remove')"
            @click="deleteTopic(item)"
          >
            ✕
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
