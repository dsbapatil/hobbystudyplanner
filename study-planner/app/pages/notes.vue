<script setup lang="ts">
// 07-pages.md: Notes page = side_by_side composition of TaskBookCard (browser) + TaskBookCard/RichNoteView (selected note).
const { t } = useI18n()
const route = useRoute()
const { snapshot, status, init } = usePlanner()

const initialSubject = computed(() => (typeof route.query.subject === 'string' ? route.query.subject.trim() : undefined))
const selected = ref<{ topicId?: number; taskId?: number } | null>(null)

onMounted(async () => {
  if (!snapshot.value && status.value === 'idle') await init()
})
</script>

<template>
  <div class="space-y-4">
    <div>
      <h1 class="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">{{ t('ui.notes.pageTitle') }}</h1>
      <p class="text-sm text-slate-500 dark:text-slate-400">{{ t('ui.notes.pageSubtitle') }}</p>
    </div>

    <div class="grid gap-4 lg:grid-cols-2 lg:items-start">
      <TaskBookCard :subject="initialSubject" @select="selected = $event" />
      <TaskBookCard v-if="selected" :key="`${selected.topicId}-${selected.taskId}`" :topic-id="selected.topicId" :task-id="selected.taskId" />
      <p v-else class="card py-8 text-center text-sm text-slate-500 dark:text-slate-400">
        {{ t('ui.book.clickToAddNotes') }}
      </p>
    </div>
  </div>
</template>
