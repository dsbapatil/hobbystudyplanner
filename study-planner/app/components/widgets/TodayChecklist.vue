<script setup lang="ts">
import type { ItemCategory, StudyItem } from '#shared/types/planner'
import { notePreviewText } from '#shared/utils/notes'
import { colorForSubject } from '#shared/utils/palette'
import { checkPlacement, effectiveDayType, isCategoryAllowed, visibleItemsOn } from '#shared/utils/rules'
import { findFirstFreeDate } from '#shared/utils/slots'

const { t } = useI18n()
const { snapshot, surface, profile, today, toggleDone, parkItem, moveItem, removeItem, addItem, updateItemNotes, openTaskBook, dispatch } = usePlanner()
const { tt, relativeDate, formatDate } = useUiText()

const focusDate = computed(() => surface.value?.focusDate ?? '')
const dayType = computed(() => (snapshot.value ? effectiveDayType(focusDate.value, snapshot.value.overrides) : 'school'))
const targetIds = computed(() => new Set(surface.value?.activePayload?.targetItemIds ?? []))

const CATEGORIES: ItemCategory[] = ['homework', 'next_day_prep', 'exam_prep']
const items = computed(() => (snapshot.value ? visibleItemsOn(focusDate.value, snapshot.value).filter((i) => i.status !== 'spillover') : []))
const groups = computed(() =>
  CATEGORIES.map((c) => ({ category: c, items: items.value.filter((i) => i.category === c) })).filter((g) => g.items.length > 0)
)
const catchUp = computed(() => snapshot.value?.items.filter((i) => i.status === 'spillover') ?? [])
const hasPending = computed(() => focusDate.value === today.value && items.value.some((i) => i.status === 'pending'))

function colorOf(item: StudyItem) {
  return snapshot.value?.exams.find((e) => e.id === item.examId)?.color ?? colorForSubject(item.subject)
}

// ----- Ticking -----
const popping = ref<number | null>(null)

async function celebrate(big: boolean) {
  const confetti = (await import('canvas-confetti')).default
  confetti({ particleCount: big ? 160 : 40, spread: big ? 100 : 55, origin: { y: 0.7 }, disableForReducedMotion: true })
}

async function tick(item: StudyItem) {
  const result = await toggleDone(item)
  if (result === 'done' || result === 'day_completed') {
    popping.value = item.id
    setTimeout(() => (popping.value = null), 500)
    celebrate(result === 'day_completed')
  }
}

// ----- Catch-up -----
function suggestion(item: StudyItem) {
  if (!snapshot.value || item.category === 'homework') return null
  return findFirstFreeDate({ category: item.category, examId: item.examId, itemId: item.id }, snapshot.value)
}

// ----- Task notes -----
const editingNotesId = ref<number | null>(null)
const noteDraft = ref('')
const savingNotes = ref(false)

function openNotes(item: StudyItem) {
  if (editingNotesId.value === item.id) {
    editingNotesId.value = null
    return
  }
  editingNotesId.value = item.id
  noteDraft.value = item.notes ?? ''
}

async function saveNotes(item: StudyItem) {
  savingNotes.value = true
  const ok = await updateItemNotes(item, noteDraft.value)
  savingNotes.value = false
  if (ok) editingNotesId.value = null
}

// ----- Quick add -----
const showAdd = ref(false)
const form = reactive({ category: 'exam_prep' as ItemCategory, subject: '', topic: '', notes: '', date: '', examId: null as number | null })
const addError = ref('')
const subjectOptions = computed(() => [...new Set([...(profile.value?.subjects ?? []), ...(snapshot.value?.exams.map((e) => e.subject) ?? [])])])
const allowedCategories = computed(() => CATEGORIES.filter((c) => isCategoryAllowed(c, effectiveDayType(form.date || focusDate.value, snapshot.value?.overrides ?? []))))

watch(showAdd, (open) => {
  if (open) {
    form.date = focusDate.value
    addError.value = ''
    if (!allowedCategories.value.includes(form.category)) form.category = allowedCategories.value[0] ?? 'exam_prep'
  }
})

async function submitAdd() {
  if (!snapshot.value) return
  addError.value = ''
  const exam = form.category === 'exam_prep' ? snapshot.value.exams.find((e) => e.id === form.examId) : undefined
  if (form.category === 'exam_prep' && !exam) {
    addError.value = t('ui.add.fillAll')
    return
  }
  const subject = exam?.subject ?? form.subject.trim()
  if (!subject || !form.topic.trim() || !form.date) {
    addError.value = t('ui.add.fillAll')
    return
  }
  const check = checkPlacement({ category: form.category, examId: exam?.id ?? null }, form.date, snapshot.value)
  if (!check.ok) {
    addError.value = tt(check.message)
    if (check.error === 'day_full') dispatch({ source: 'app', type: 'day_full', date: form.date })
    return
  }
  const ok = await addItem({
    scheduledDate: form.date,
    subject,
    category: form.category,
    topicOrSection: form.topic.trim(),
    examId: exam?.id ?? null,
    notes: form.notes.trim()
  })
  if (ok) {
    form.topic = ''
    form.notes = ''
    showAdd.value = false
  }
}
</script>

<template>
  <section class="card space-y-4">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-lg font-bold">{{ t('ui.checklist.title', { date: focusDate ? relativeDate(focusDate) : '' }) }}</h2>
      <button class="btn btn-soft" @click="showAdd = !showAdd">{{ showAdd ? t('ui.cancel') : t('ui.add.button') }}</button>
    </div>

    <p v-if="dayType !== 'school'" class="rounded-2xl bg-slate-100 p-3 text-sm dark:bg-slate-700/50">{{ t('ui.checklist.masked') }}</p>

    <form v-if="showAdd" class="grid gap-2 rounded-2xl bg-slate-50 p-3 dark:bg-slate-900/50" @submit.prevent="submitAdd">
      <div class="grid grid-cols-2 gap-2">
        <select v-model="form.category" class="input" :aria-label="t('ui.add.category')">
          <option v-for="c in CATEGORIES" :key="c" :value="c" :disabled="!allowedCategories.includes(c)">{{ t(`ui.category.${c}`) }}</option>
        </select>
        <input v-model="form.date" type="date" class="input" :min="today" :aria-label="t('ui.add.date')" />
      </div>
      <select v-if="form.category === 'exam_prep'" v-model="form.examId" class="input" :aria-label="t('ui.add.exam')">
        <option :value="null">{{ t('ui.add.pickExam') }}</option>
        <option v-for="e in snapshot?.exams ?? []" :key="e.id" :value="e.id">{{ e.subject }}: {{ e.title }} ({{ formatDate(e.examDate) }})</option>
      </select>
      <template v-else>
        <input v-model="form.subject" class="input" list="subject-list" :placeholder="t('ui.add.subject')" />
        <datalist id="subject-list"><option v-for="s in subjectOptions" :key="s" :value="s" /></datalist>
      </template>
      <input v-model="form.topic" class="input" :placeholder="t('ui.add.topic')" />
      <textarea v-model="form.notes" class="input min-h-16 text-sm" :placeholder="t('ui.notes.placeholder')" />
      <p v-if="addError" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ addError }}</p>
      <button class="btn btn-primary" type="submit">{{ t('ui.add.submit') }}</button>
    </form>

    <p v-if="groups.length === 0 && dayType === 'school'" class="py-4 text-center text-slate-500">{{ t('ui.checklist.empty') }}</p>

    <div v-for="g in groups" :key="g.category">
      <h3 class="mb-1 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">{{ t(`ui.category.${g.category}`) }}</h3>
      <TransitionGroup name="widget" tag="ul" class="relative space-y-2">
        <li
          v-for="item in g.items"
          :key="item.id"
          class="space-y-2 rounded-2xl border-l-8 bg-slate-50 p-2 pr-3 dark:bg-slate-900/40"
          :class="{ 'ring-2 ring-amber-400': targetIds.has(item.id) }"
          :style="{ borderLeftColor: colorOf(item) }"
        >
          <div class="flex items-center gap-3">
            <button
              class="flex size-11 shrink-0 items-center justify-center rounded-full border-2 text-xl transition"
              :class="[item.status === 'done' ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 dark:border-slate-500', popping === item.id ? 'scale-125' : '']"
              :aria-label="item.status === 'done' ? t('ui.checklist.untick') : t('ui.checklist.tick')"
              :aria-pressed="item.status === 'done'"
              @click="tick(item)"
            >
              <span v-if="item.status === 'done'">✓</span>
            </button>
            <button class="min-w-0 flex-1 text-left" type="button" @click="openTaskBook(item.id, 'day')">
              <p class="truncate font-semibold hover:text-indigo-600 dark:hover:text-indigo-300" :class="{ 'text-slate-400 line-through': item.status === 'done' }">
                {{ item.topicOrSection }}
              </p>
              <p class="text-xs text-slate-500 dark:text-slate-400">{{ item.subject }}</p>
              <p v-if="notePreviewText(item.notes)" class="mt-0.5 truncate text-xs text-indigo-600 dark:text-indigo-300">
                📝 {{ notePreviewText(item.notes) }}
              </p>
            </button>
            <button
              class="btn !min-h-9 !px-2.5 text-xs"
              :class="item.notes ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200' : 'btn-soft'"
              :aria-label="t('ui.notes.edit')"
              @click="openTaskBook(item.id, 'day')"
            >
              📝
            </button>
            <button v-if="item.status === 'pending'" class="btn btn-soft !min-h-9 !px-3 text-xs" @click="parkItem(item)">{{ t('ui.checklist.park') }}</button>
          </div>
          <div v-if="editingNotesId === item.id" class="space-y-2 pl-14">
            <textarea v-model="noteDraft" class="input min-h-20 text-sm" :placeholder="t('ui.notes.placeholder')" />
            <div class="flex justify-end gap-2">
              <button class="btn btn-soft !min-h-9 !px-3 text-xs" type="button" @click="editingNotesId = null">{{ t('ui.cancel') }}</button>
              <button class="btn btn-primary !min-h-9 !px-3 text-xs" type="button" :disabled="savingNotes" @click="saveNotes(item)">{{ t('ui.save') }}</button>
            </div>
          </div>
        </li>
      </TransitionGroup>
    </div>

    <button v-if="hasPending" class="btn btn-soft w-full" @click="dispatch({ source: 'human', type: 'didnt_finish_clicked' })">
      {{ t('ui.checklist.didntFinish') }}
    </button>

    <div v-if="catchUp.length > 0" class="border-t border-slate-200 pt-3 dark:border-slate-700">
      <h3 class="mb-2 text-sm font-bold">{{ t('ui.catchup.title', { count: catchUp.length }) }}</h3>
      <ul class="space-y-2">
        <li v-for="item in catchUp" :key="item.id" class="flex flex-wrap items-center gap-2 rounded-2xl bg-slate-50 p-2 dark:bg-slate-900/40">
          <span class="size-3 shrink-0 rounded-full" :style="{ background: colorOf(item) }" />
          <span class="min-w-0 flex-1 truncate text-sm">{{ item.subject }}: {{ item.topicOrSection }}</span>
          <template v-if="item.category !== 'homework'">
            <button v-if="suggestion(item)" class="btn btn-primary !min-h-9 !px-3 text-xs" @click="moveItem(item, suggestion(item)!)">
              {{ t('ui.catchup.reschedule', { date: formatDate(suggestion(item)!) }) }}
            </button>
            <span v-else class="text-xs text-slate-500">{{ t('ui.catchup.noSlot') }}</span>
          </template>
          <button class="btn btn-danger !min-h-9 !px-3 text-xs" @click="removeItem(item)">{{ t('ui.remove') }}</button>
        </li>
      </ul>
    </div>
  </section>
</template>
