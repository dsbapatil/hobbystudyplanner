<script setup lang="ts">
import type { StudyItem, Topic } from '#shared/types/planner'
import { notePreviewText } from '#shared/utils/notes'
import { colorForSubject } from '#shared/utils/palette'

// Full TaskBookCard component (04-components.md, 07-pages.md):
// - When given `taskId` or `topicId` (e.g. inside a modal), focuses on editing/reading that note.
// - When rendered on /notes without a locked id, browses subjects & topics with search, filter, rename, delete and edit.
const props = defineProps<{
  taskId?: number
  topicId?: number
  subject?: string
}>()
const emit = defineEmits<{ select: [target: { topicId?: number; taskId?: number }] }>()

const { t } = useI18n()
const { snapshot, updateItemNotes, updateItem, removeItem, updateTopic, deleteTopic } = usePlanner()
const { formatDate } = useUiText()

const isSingleTarget = computed(() => props.taskId != null || props.topicId != null)

// --- Single-item / single-topic editor mode ---
const targetTask = computed<StudyItem | null>(() => {
  const items = snapshot.value?.items ?? []
  if (props.taskId != null) return items.find((i) => i.id === props.taskId) ?? null
  if (props.topicId != null) return items.find((i) => i.topicId === props.topicId) ?? null
  return null
})

const targetTopic = computed<Topic | null>(() => {
  const topics = snapshot.value?.topics ?? []
  if (props.topicId != null) return topics.find((tp) => tp.id === props.topicId) ?? null
  if (targetTask.value?.topicId != null) return topics.find((tp) => tp.id === targetTask.value!.topicId) ?? null
  return null
})

const noteDraft = ref('')
const editing = ref(false)
const savingNote = ref(false)

watch(
  [targetTopic, targetTask],
  ([tp, it]) => {
    noteDraft.value = tp?.studyNote || it?.notes || ''
    editing.value = !noteDraft.value.trim()
  },
  { immediate: true }
)

async function saveNote() {
  if (savingNote.value) return
  savingNote.value = true
  let ok = false
  if (targetTopic.value) ok = await updateTopic(targetTopic.value.id, { studyNote: noteDraft.value })
  else if (targetTask.value) ok = await updateItemNotes(targetTask.value, noteDraft.value)
  savingNote.value = false
  if (ok) editing.value = false
}

// --- Browser mode (/notes) ---
const selectedSubject = ref<string>(props.subject || '__all__')
const search = ref('')
const onlyWithNotes = ref(false)
const activeKey = ref<string | null>(null)
const editingId = ref<number | null>(null)
const editTitle = ref('')
const editBusy = ref(false)

watch(
  () => props.subject,
  (s) => {
    if (s) selectedSubject.value = s
  }
)

const subjects = computed(() => {
  const names = new Set((snapshot.value?.items ?? []).map((i) => i.subject))
  return [...names].sort((a, b) => a.localeCompare(b))
})

const topicsById = computed(() => new Map((snapshot.value?.topics ?? []).map((tp) => [tp.id, tp])))

function itemNote(item: StudyItem): string {
  const topicNote = item.topicId != null ? topicsById.value.get(item.topicId)?.studyNote : ''
  return topicNote || item.notes || ''
}

const grouped = computed(() => {
  const q = search.value.trim().toLowerCase()
  const items = (snapshot.value?.items ?? []).filter((i) => {
    if (selectedSubject.value !== '__all__' && i.subject.toLowerCase() !== selectedSubject.value.toLowerCase()) return false
    const preview = notePreviewText(itemNote(i))
    if (onlyWithNotes.value && !preview) return false
    if (q && !`${i.subject} ${i.topicOrSection} ${preview}`.toLowerCase().includes(q)) return false
    return true
  })
  const map = new Map<string, StudyItem[]>()
  for (const it of items) {
    const arr = map.get(it.subject) ?? []
    arr.push(it)
    map.set(it.subject, arr)
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([subject, list]) => ({
      subject,
      color: snapshot.value?.exams.find((e) => e.subject === subject)?.color ?? colorForSubject(subject),
      items: [...list].sort((a, b) => a.topicOrSection.localeCompare(b.topicOrSection) || a.scheduledDate.localeCompare(b.scheduledDate))
    }))
})

function selectItem(item: StudyItem) {
  activeKey.value = `item-${item.id}`
  emit('select', item.topicId != null ? { topicId: item.topicId, taskId: item.id } : { taskId: item.id })
}

function startRename(item: StudyItem) {
  editingId.value = item.id
  editTitle.value = item.topicOrSection
}

async function commitRename(item: StudyItem) {
  const title = editTitle.value.trim()
  if (!title || editBusy.value) return
  if (title === item.topicOrSection) {
    editingId.value = null
    return
  }
  editBusy.value = true
  const ok = item.topicId != null ? await updateTopic(item.topicId, { name: title }) : await updateItem(item, { topicOrSection: title })
  editBusy.value = false
  if (ok) editingId.value = null
}

async function confirmRemove(item: StudyItem) {
  if (!window.confirm(t('ui.confirmDeleteItem', { topic: item.topicOrSection }))) return
  if (editingId.value === item.id) editingId.value = null
  if (item.topicId != null) await deleteTopic(item.topicId)
  else await removeItem(item)
}
</script>

<template>
  <!-- Single-topic / single-task note view & editor (used in modals and detail panels) -->
  <section v-if="isSingleTarget" class="card space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <p v-if="targetTopic || targetTask" class="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          {{ targetTopic?.subject ?? targetTask?.subject }}
          <span v-if="targetTask"> · {{ formatDate(targetTask.scheduledDate) }}</span>
        </p>
        <h2 class="text-lg font-bold">{{ targetTopic?.name ?? targetTask?.topicOrSection ?? t('ui.book.open') }}</h2>
      </div>
      <button class="btn btn-soft !min-h-10 !px-3 text-xs" type="button" @click="editing = !editing">
        {{ editing ? t('ui.cancel') : t('ui.edit') }}
      </button>
    </div>

    <form v-if="editing" class="space-y-3" @submit.prevent="saveNote">
      <textarea
        v-model="noteDraft"
        class="input min-h-48 font-mono text-sm"
        :placeholder="t('ui.notes.placeholder')"
      />
      <div class="flex justify-end gap-2">
        <button class="btn btn-soft !min-h-10 text-xs" type="button" @click="editing = false">{{ t('ui.cancel') }}</button>
        <button class="btn btn-primary !min-h-10 text-xs" type="submit" :disabled="savingNote">{{ t('ui.save') }}</button>
      </div>
    </form>

    <div v-else>
      <RichNoteView v-if="noteDraft.trim()" :content="noteDraft" />
      <p v-else class="py-4 text-center text-sm italic text-slate-400">{{ t('ui.book.clickToAddNotes') }}</p>
    </div>
  </section>

  <!-- Browser mode (/notes) -->
  <div v-else class="space-y-4">
    <div class="card space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn !min-h-10 !px-3 text-xs"
          :class="selectedSubject === '__all__' ? 'btn-primary' : 'btn-soft'"
          @click="selectedSubject = '__all__'"
        >
          {{ t('ui.notes.allSubjects') }}
        </button>
        <button
          v-for="s in subjects"
          :key="s"
          type="button"
          class="btn !min-h-10 !px-3 text-xs"
          :class="selectedSubject === s ? 'btn-primary' : 'btn-soft'"
          @click="selectedSubject = s"
        >
          {{ s }}
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-3">
        <input v-model="search" class="input flex-1" :placeholder="t('ui.notes.search')" />
        <label class="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
          <input v-model="onlyWithNotes" type="checkbox" class="size-4 accent-indigo-600" />
          {{ t('ui.notes.onlyWithNotes') }}
        </label>
      </div>
    </div>

    <p v-if="grouped.length === 0" class="card py-8 text-center text-slate-500 dark:text-slate-400">
      {{ t('ui.notes.empty') }}
    </p>

    <section v-for="group in grouped" :key="group.subject" class="card space-y-3">
      <div class="flex items-center gap-2 border-b border-slate-200 pb-2 dark:border-slate-700">
        <span class="size-3.5 rounded-full" :style="{ backgroundColor: group.color }" />
        <h2 class="text-base font-bold">{{ group.subject }}</h2>
        <span class="text-xs text-slate-500 dark:text-slate-400">({{ group.items.length }})</span>
      </div>

      <div class="space-y-2">
        <article
          v-for="item in group.items"
          :key="item.id"
          class="space-y-1.5 rounded-2xl border-l-8 bg-slate-50 p-3 transition dark:bg-slate-900/50"
          :class="activeKey === `item-${item.id}` ? 'ring-2 ring-indigo-500' : ''"
          :style="{ borderLeftColor: group.color }"
        >
          <form v-if="editingId === item.id" class="flex flex-wrap items-center gap-2" @submit.prevent="commitRename(item)" @keydown.esc="editingId = null">
            <input v-model="editTitle" class="input min-w-0 flex-1" :aria-label="t('ui.draft.topic')" />
            <button class="btn btn-primary !min-h-9 !px-3 text-xs" type="submit" :disabled="editBusy || !editTitle.trim()">{{ t('ui.save') }}</button>
            <button class="btn btn-soft !min-h-9 !px-3 text-xs" type="button" @click="editingId = null">{{ t('ui.cancel') }}</button>
          </form>
          <div v-else class="flex flex-wrap items-center justify-between gap-2">
            <button class="min-w-0 flex-1 text-left" type="button" @click="selectItem(item)">
              <h3 class="truncate font-semibold hover:text-indigo-600 dark:hover:text-indigo-300">{{ item.topicOrSection }}</h3>
              <p class="text-xs text-slate-500 dark:text-slate-400">
                {{ t(`ui.kind.${item.kind}`) }} · {{ formatDate(item.scheduledDate) }}
                <span v-if="item.status === 'done'"> · ✓</span>
              </p>
            </button>
            <div class="flex items-center gap-1.5">
              <button class="btn btn-soft !min-h-9 !px-2.5 text-xs" type="button" :aria-label="t('ui.edit')" @click="startRename(item)">✎</button>
              <button class="btn btn-danger !min-h-9 !px-2.5 text-xs" type="button" :aria-label="t('ui.remove')" @click="confirmRemove(item)">✕</button>
            </div>
          </div>
          <button
            class="block w-full rounded-xl bg-white/80 px-3 py-1.5 text-left text-xs text-slate-600 hover:bg-white dark:bg-slate-800/70 dark:text-slate-300"
            type="button"
            @click="selectItem(item)"
          >
            {{ notePreviewText(itemNote(item)) || t('ui.book.clickToAddNotes') }}
          </button>
        </article>
      </div>
    </section>
  </div>
</template>
