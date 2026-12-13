<script setup lang="ts">
import type { IsoDate, ItemCategory, StudyItem } from '#shared/types/planner'
import { notePreviewText } from '#shared/utils/notes'
import { colorForSubject, DEFAULT_SUBJECTS } from '#shared/utils/palette'
import { checkPlacement, effectiveDayType, isCategoryAllowed, visibleItemsOn } from '#shared/utils/rules'
import { findFirstFreeDate } from '#shared/utils/slots'
import { filterItemsByScope, hasActiveScopeFilter } from '#shared/utils/surface'

const props = defineProps<{
  date?: IsoDate
  subject?: string
  examId?: number
}>()

const { t } = useI18n()
const { snapshot, surface, profile, today, toggleDone, parkItem, moveItem, updateItem, removeItem, addItem, openTaskBook, hasMadeProgress, dispatch } = usePlanner()
const { tt, relativeDate, formatDate } = useUiText()

const focusDate = computed(() => props.date ?? surface.value?.focusDate ?? '')
const activeScope = computed(() => ({
  subject: props.subject ?? surface.value?.scope?.subject,
  examId: props.examId ?? surface.value?.scope?.examId
}))
const isScoped = computed(() => hasActiveScopeFilter(activeScope.value))
const scopeLabel = computed(() => {
  if (activeScope.value.examId != null) {
    const ex = snapshot.value?.exams.find((e) => e.id === activeScope.value.examId)
    return ex ? `${ex.subject}: ${ex.title}` : t('ui.scope.exam')
  }
  return activeScope.value.subject ?? ''
})

const dayType = computed(() => (snapshot.value ? effectiveDayType(focusDate.value, snapshot.value.overrides) : 'school'))
const targetIds = computed(() => new Set(surface.value?.activePayload?.targetItemIds ?? []))

const CATEGORIES: ItemCategory[] = ['homework', 'next_day_prep', 'exam_prep']
const allDayItems = computed(() => (snapshot.value ? visibleItemsOn(focusDate.value, snapshot.value).filter((i) => i.status !== 'spillover') : []))
const items = computed(() => filterItemsByScope(allDayItems.value, activeScope.value))
const groups = computed(() =>
  CATEGORIES.map((c) => ({
    category: c,
    items: items.value.filter((i) => i.category === c),
    allowed: isCategoryAllowed(c, dayType.value)
  }))
)
const allEmpty = computed(() => groups.value.every((g) => g.items.length === 0))
const catchUp = computed(() => snapshot.value?.items.filter((i) => i.status === 'spillover') ?? [])
const hasPending = computed(() => focusDate.value === today.value && allDayItems.value.some((i) => i.status === 'pending'))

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

// ----- Inline rename / delete -----
const editingItemId = ref<number | null>(null)
const editTitle = ref('')
const editBusy = ref(false)
const editMetaId = ref<number | null>(null)

function startRename(item: StudyItem) {
  editingItemId.value = item.id
  editTitle.value = item.topicOrSection
}

function cancelRename() {
  editMetaId.value = null
  editingItemId.value = null
  editTitle.value = ''
}

async function saveRename(item: StudyItem) {
  const title = editTitle.value.trim()
  if (!title || editBusy.value) return
  if (title === item.topicOrSection) {
    cancelRename()
    return
  }
  editBusy.value = true
  const ok = await updateItem(item, { topicOrSection: title })
  editBusy.value = false
  if (ok) cancelRename()
}

async function confirmRemove(item: StudyItem) {
  if (!window.confirm(t('ui.confirmDeleteItem', { topic: item.topicOrSection }))) return
  if (editingItemId.value === item.id) cancelRename()
  await removeItem(item)
}

// ----- Quick add -----
const showAdd = ref(false)
const showMoreAdd = ref(false)
const form = reactive({ category: 'homework' as ItemCategory, subject: '', topic: '', notes: '', date: '', examId: null as number | null })
const addError = ref('')
const subjectOptions = computed(() => {
  const base = profile.value?.subjects?.length ? profile.value.subjects : [...DEFAULT_SUBJECTS]
  return [...new Set([...base, ...(snapshot.value?.exams.map((e) => e.subject) ?? [])])]
})
const allowedCategories = computed(() => CATEGORIES.filter((c) => isCategoryAllowed(c, effectiveDayType(form.date || focusDate.value, snapshot.value?.overrides ?? []))))
const needsExam = computed(() => form.category === 'exam_prep' || !allowedCategories.value.includes('homework'))

watch(showAdd, (open) => {
  if (open) {
    form.date = focusDate.value
    form.examId = null
    showMoreAdd.value = false
    addError.value = ''
    form.category = allowedCategories.value.includes('homework') ? 'homework' : 'exam_prep'
  }
})

watch(
  () => form.examId,
  (id) => {
    if (id != null) form.category = 'exam_prep'
  }
)

async function openAddFor(category: ItemCategory) {
  showAdd.value = true
  await nextTick()
  form.category = category
  form.examId = null
}

async function submitAdd() {
  if (!snapshot.value) return
  addError.value = ''
  const effectiveCategory: ItemCategory = form.examId != null ? 'exam_prep' : form.category
  const exam = effectiveCategory === 'exam_prep' ? snapshot.value.exams.find((e) => e.id === form.examId) : undefined
  if (effectiveCategory === 'exam_prep' && !exam) {
    addError.value = t('ui.add.fillAll')
    return
  }
  const subject = exam?.subject ?? form.subject.trim()
  if (!subject || !form.topic.trim() || !form.date) {
    addError.value = t('ui.add.fillAll')
    return
  }
  const check = checkPlacement({ category: effectiveCategory, examId: exam?.id ?? null }, form.date, snapshot.value)
  if (!check.ok) {
    addError.value = tt(check.message)
    if (check.error === 'day_full') dispatch({ source: 'app', type: 'day_full', date: form.date })
    return
  }
  const ok = await addItem({
    scheduledDate: form.date,
    subject,
    category: effectiveCategory,
    topicOrSection: form.topic.trim(),
    examId: exam?.id ?? null,
    notes: form.notes.trim()
  })
  if (ok) {
    form.topic = ''
    form.notes = ''
    form.examId = null
    showMoreAdd.value = false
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

    <div
      v-if="isScoped"
      class="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-800 ring-1 ring-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-200 dark:ring-indigo-800"
      role="status"
    >
      <span>{{ t('ui.scope.showing', { label: scopeLabel }) }}</span>
      <button
        class="inline-flex min-h-8 items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-200 transition hover:bg-indigo-100 dark:bg-slate-800 dark:text-indigo-200 dark:ring-indigo-700"
        type="button"
        :aria-label="t('ui.scope.clear')"
        @click="dispatch({ source: 'human', type: 'scope_cleared' })"
      >
        {{ scopeLabel }} ✕
      </button>
    </div>

    <p v-if="dayType === 'vacation'" class="rounded-2xl bg-slate-100 p-3 text-sm dark:bg-slate-700/50">{{ t('ui.checklist.masked') }}</p>

    <form v-if="showAdd" class="grid gap-2.5 rounded-2xl bg-slate-50 p-3 dark:bg-slate-900/50" @submit.prevent="submitAdd">
      <select v-if="needsExam" v-model="form.examId" class="input" :aria-label="t('ui.add.exam')">
        <option :value="null">{{ t('ui.add.pickExam') }}</option>
        <option v-for="e in snapshot?.exams ?? []" :key="e.id" :value="e.id">{{ e.subject }}: {{ e.title }} ({{ formatDate(e.examDate) }})</option>
      </select>
      <template v-else>
        <div v-if="subjectOptions.length > 0" class="flex flex-wrap gap-1.5">
          <button
            v-for="s in subjectOptions"
            :key="s"
            type="button"
            class="rounded-full px-3 py-1.5 text-xs font-semibold transition"
            :class="form.subject === s ? 'bg-indigo-600 text-white' : 'bg-white text-slate-700 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700'"
            @click="form.subject = s"
          >
            {{ s }}
          </button>
        </div>
        <input v-model="form.subject" class="input" list="subject-list" :placeholder="t('ui.add.subject')" />
        <datalist id="subject-list"><option v-for="s in subjectOptions" :key="s" :value="s" /></datalist>
      </template>

      <input v-model="form.topic" class="input" :placeholder="t('ui.add.topic')" />

      <div>
        <button class="text-xs font-semibold text-indigo-600 underline-offset-2 hover:underline dark:text-indigo-300" type="button" @click="showMoreAdd = !showMoreAdd">
          {{ showMoreAdd ? t('ui.add.lessOptions') : t('ui.add.moreOptions') }}
        </button>
      </div>

      <div v-if="showMoreAdd" class="grid gap-2">
        <div class="grid grid-cols-2 gap-2">
          <select v-model="form.category" class="input" :aria-label="t('ui.add.category')">
            <option v-for="c in CATEGORIES" :key="c" :value="c" :disabled="!allowedCategories.includes(c)">{{ t(`ui.category.${c}`) }}</option>
          </select>
          <input v-model="form.date" type="date" class="input" :min="today" :aria-label="t('ui.add.date')" />
        </div>
        <select v-if="!needsExam && (snapshot?.exams.length ?? 0) > 0" v-model="form.examId" class="input" :aria-label="t('ui.add.exam')">
          <option :value="null">{{ t('ui.add.linkExamOptional') }}</option>
          <option v-for="e in snapshot?.exams ?? []" :key="e.id" :value="e.id">{{ e.subject }}: {{ e.title }} ({{ formatDate(e.examDate) }})</option>
        </select>
        <textarea v-model="form.notes" class="input min-h-16 text-sm" :placeholder="t('ui.notes.placeholder')" />
      </div>

      <p v-if="addError" class="text-sm font-medium text-rose-600 dark:text-rose-300" role="alert">{{ addError }}</p>
      <button class="btn btn-primary" type="submit">{{ t('ui.add.submit') }}</button>
    </form>

    <div v-if="isScoped && allEmpty" class="space-y-2 py-2 text-center text-slate-500">
      <p>{{ t('ui.scope.empty', { label: scopeLabel }) }}</p>
      <button
        class="btn btn-soft !min-h-11 !px-4 text-xs"
        type="button"
        @click="dispatch({ source: 'human', type: 'scope_cleared' })"
      >
        {{ t('ui.scope.showAll') }}
      </button>
    </div>

    <div v-for="g in groups" :key="g.category" :class="{ 'opacity-50': !g.allowed }">
      <div class="mb-1 flex items-center justify-between gap-2">
        <h3 class="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">{{ t(`ui.category.${g.category}`) }}</h3>
        <button
          v-if="g.allowed"
          class="flex size-8 items-center justify-center rounded-full bg-slate-100 text-base font-bold text-slate-600 transition hover:bg-indigo-100 hover:text-indigo-700 dark:bg-slate-700 dark:text-slate-200"
          type="button"
          :aria-label="t('ui.checklist.addTo', { section: t(`ui.category.${g.category}`) })"
          :title="t('ui.checklist.addTo', { section: t(`ui.category.${g.category}`) })"
          @click="openAddFor(g.category)"
        >
          +
        </button>
      </div>
      <p v-if="!g.allowed" class="text-xs italic text-slate-500 dark:text-slate-400">{{ t('ui.checklist.notNeeded') }}</p>
      <p v-else-if="g.items.length === 0" class="text-xs italic text-slate-500 dark:text-slate-400">{{ t('ui.checklist.sectionEmpty') }}</p>
      <TransitionGroup v-if="g.items.length > 0" name="widget" tag="ul" class="relative space-y-2">
        <li
          v-for="item in g.items"
          :key="item.id"
          class="rounded-2xl border-l-8 bg-slate-50 p-2 pr-3 dark:bg-slate-900/40"
          :class="{ 'ring-2 ring-amber-400': targetIds.has(item.id) }"
          :style="{ borderLeftColor: colorOf(item) }"
        >
          <div v-if="editingItemId === item.id" class="space-y-2">
          <form
            class="flex flex-wrap items-center gap-2 p-1"
            @submit.prevent="saveRename(item)"
            @keydown.esc="cancelRename"
          >
            <input v-model="editTitle" class="input min-w-0 flex-1" :aria-label="t('ui.draft.topic')" />
            <button class="btn btn-primary !min-h-10 !px-3 text-xs" type="submit" :disabled="editBusy || !editTitle.trim()">
              {{ t('ui.save') }}
            </button>
            <button class="btn btn-soft !min-h-10 !px-3 text-xs" type="button" @click="editMetaId = editMetaId === item.id ? null : item.id">
              {{ t('ui.item.editDetails') }}
            </button>
            <button class="btn btn-soft !min-h-10 !px-3 text-xs" type="button" @click="cancelRename">
              {{ t('ui.cancel') }}
            </button>
          </form>
          <ItemMetaEditor v-if="editMetaId === item.id" :item="item" @saved="cancelRename" @cancel="editMetaId = null" />
          </div>
          <div v-else class="flex items-center gap-2 sm:gap-3">
            <button
              class="flex size-11 shrink-0 items-center justify-center rounded-full border-2 text-xl transition"
              :class="[item.status === 'done' ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 dark:border-slate-500', popping === item.id ? 'scale-125' : '']"
              :aria-label="item.status === 'done' ? t('ui.checklist.untick') : t('ui.checklist.tick')"
              :aria-pressed="item.status === 'done'"
              @click="tick(item)"
            >
              <span v-if="item.status === 'done'">✓</span>
            </button>
            <button class="min-w-0 flex-1 py-1 text-left" type="button" @click="openTaskBook(item.id, 'day')">
              <p class="truncate font-semibold hover:text-indigo-600 dark:hover:text-indigo-300" :class="{ 'text-slate-400 line-through': item.status === 'done' }">
                {{ item.topicOrSection }}
              </p>
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-xs text-slate-500 dark:text-slate-400">{{ item.subject }}</span>
                <span v-if="item.estMinutes" class="text-xs text-slate-400 dark:text-slate-500">~{{ item.estMinutes }} {{ t('ui.draft.min') }}</span>
                <span
                  v-if="item.status === 'pending' && hasMadeProgress(item.id)"
                  class="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200"
                >
                  {{ t('ui.nextStep.inProgress') }}
                </span>
              </div>
              <p v-if="notePreviewText(item.notes)" class="mt-0.5 truncate text-xs text-indigo-600 dark:text-indigo-300">
                📝 {{ notePreviewText(item.notes) }}
              </p>
            </button>
            <button v-if="item.status === 'pending'" class="btn btn-soft !min-h-11 !px-3 text-xs" @click="parkItem(item)">{{ t('ui.checklist.park') }}</button>
            <button
              class="btn btn-soft !min-h-11 !px-3 text-xs"
              type="button"
              :aria-label="t('ui.edit')"
              :title="t('ui.edit')"
              @click="startRename(item)"
            >
              ✎
            </button>
            <button
              class="btn btn-danger !min-h-11 !px-3 text-xs"
              type="button"
              :aria-label="t('ui.remove')"
              :title="t('ui.remove')"
              @click="confirmRemove(item)"
            >
              ✕
            </button>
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
            <button v-if="suggestion(item)" class="btn btn-primary !min-h-11 !px-3 text-xs" @click="moveItem(item, suggestion(item)!)">
              {{ t('ui.catchup.reschedule', { date: formatDate(suggestion(item)!) }) }}
            </button>
            <span v-else class="text-xs text-slate-500">{{ t('ui.catchup.noSlot') }}</span>
          </template>
          <button class="btn btn-danger !min-h-11 !px-3 text-xs" @click="removeItem(item)">{{ t('ui.remove') }}</button>
        </li>
      </ul>
    </div>
  </section>
</template>
