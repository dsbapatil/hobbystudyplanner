<script setup lang="ts">
import type { StudyItem } from '#shared/types/planner'
import { notePreviewText } from '#shared/utils/notes'
import { colorForSubject } from '#shared/utils/palette'

const { t } = useI18n()
const route = useRoute()
const { snapshot, status, init, openTaskBook, updateItem, removeItem } = usePlanner()
const { formatDate } = useUiText()

const selectedSubject = ref<string>('__all__')
const search = ref('')
const onlyWithNotes = ref(false)
const editingId = ref<number | null>(null)
const editTitle = ref('')
const editBusy = ref(false)

function startEdit(item: StudyItem) {
  editingId.value = item.id
  editTitle.value = item.topicOrSection
}

function cancelEdit() {
  editingId.value = null
  editTitle.value = ''
}

async function saveEdit(item: StudyItem) {
  const title = editTitle.value.trim()
  if (!title || editBusy.value) return
  if (title === item.topicOrSection) {
    cancelEdit()
    return
  }
  editBusy.value = true
  const ok = await updateItem(item, { topicOrSection: title })
  editBusy.value = false
  if (ok) cancelEdit()
}

async function confirmRemove(item: StudyItem) {
  if (!window.confirm(t('ui.confirmDeleteItem', { topic: item.topicOrSection }))) return
  if (editingId.value === item.id) cancelEdit()
  await removeItem(item)
}

onMounted(async () => {
  if (!snapshot.value && status.value === 'idle') await init()
})

watch(
  () => route.query.subject,
  (q) => {
    if (typeof q === 'string' && q.trim()) {
      const match = (snapshot.value?.items ?? []).find((i) => i.subject.toLowerCase() === q.trim().toLowerCase())
      selectedSubject.value = match?.subject ?? q.trim()
    }
  },
  { immediate: true }
)

const subjects = computed(() => {
  const names = new Set((snapshot.value?.items ?? []).map((i) => i.subject))
  return [...names].sort((a, b) => a.localeCompare(b))
})

const grouped = computed(() => {
  const q = search.value.trim().toLowerCase()
  const items = (snapshot.value?.items ?? []).filter((i) => {
    if (selectedSubject.value !== '__all__' && i.subject !== selectedSubject.value) return false
    if (onlyWithNotes.value && !notePreviewText(i.notes)) return false
    if (q && !`${i.subject} ${i.topicOrSection} ${notePreviewText(i.notes)}`.toLowerCase().includes(q)) return false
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
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h1 class="text-xl font-bold">{{ t('ui.notes.pageTitle') }}</h1>
        <p class="text-sm text-slate-500 dark:text-slate-400">{{ t('ui.notes.pageSubtitle') }}</p>
      </div>
      <NuxtLink to="/" class="btn btn-soft">← {{ t('ui.notes.back') }}</NuxtLink>
    </div>

    <div class="card space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <button
          class="btn !min-h-11 !px-3.5 text-xs"
          :class="selectedSubject === '__all__' ? 'btn-primary' : 'btn-soft'"
          @click="selectedSubject = '__all__'"
        >
          {{ t('ui.notes.allSubjects') }}
        </button>
        <button
          v-for="s in subjects"
          :key="s"
          class="btn !min-h-11 !px-3.5 text-xs"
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
        <h2 class="text-lg font-bold">{{ group.subject }}</h2>
        <span class="text-xs text-slate-500 dark:text-slate-400">({{ group.items.length }})</span>
      </div>

      <div class="space-y-3">
        <article
          v-for="item in group.items"
          :key="item.id"
          class="space-y-2 rounded-2xl border-l-8 bg-slate-50 p-3 dark:bg-slate-900/50"
          :style="{ borderLeftColor: group.color }"
        >
          <form
            v-if="editingId === item.id"
            class="flex flex-wrap items-center gap-2"
            @submit.prevent="saveEdit(item)"
            @keydown.esc="cancelEdit"
          >
            <input v-model="editTitle" class="input min-w-0 flex-1" :aria-label="t('ui.draft.topic')" />
            <button class="btn btn-primary !min-h-9 !px-3 text-xs" type="submit" :disabled="editBusy || !editTitle.trim()">{{ t('ui.save') }}</button>
            <button class="btn btn-soft !min-h-9 !px-3 text-xs" type="button" @click="cancelEdit">{{ t('ui.cancel') }}</button>
          </form>
          <div v-else class="flex flex-wrap items-center justify-between gap-2">
            <button class="text-left" type="button" @click="openTaskBook(item.id, 'subject')">
              <h3 class="font-semibold hover:text-indigo-600 dark:hover:text-indigo-300">{{ item.topicOrSection }}</h3>
              <p class="text-xs text-slate-500 dark:text-slate-400">
                {{ t(`ui.category.${item.category}`) }} · {{ formatDate(item.scheduledDate) }}
                <span v-if="item.status === 'done'"> · ✓</span>
              </p>
            </button>
            <div class="flex items-center gap-2">
              <button class="btn btn-primary !min-h-9 !px-3 text-xs" type="button" @click="openTaskBook(item.id, 'subject')">📖 {{ t('ui.book.open') }}</button>
              <button
                class="btn btn-soft !min-h-9 !px-2.5 text-xs"
                type="button"
                :aria-label="t('ui.edit')"
                :title="t('ui.edit')"
                @click="startEdit(item)"
              >
                ✎
              </button>
              <button
                class="btn btn-danger !min-h-9 !px-2.5 text-xs"
                type="button"
                :aria-label="t('ui.remove')"
                :title="t('ui.remove')"
                @click="confirmRemove(item)"
              >
                ✕
              </button>
            </div>
          </div>
          <button
            class="block w-full rounded-xl bg-white/80 px-3 py-2 text-left text-sm text-slate-600 hover:bg-white dark:bg-slate-800/70 dark:text-slate-300 dark:hover:bg-slate-800"
            type="button"
            @click="openTaskBook(item.id, 'subject')"
          >
            {{ notePreviewText(item.notes) || t('ui.book.clickToAddNotes') }}
          </button>
        </article>
      </div>
    </section>
  </div>
</template>
