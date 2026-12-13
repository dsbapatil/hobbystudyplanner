<script setup lang="ts">
import type { ItemCategory, StudyItem } from '#shared/types/planner'
import { DEFAULT_SUBJECTS } from '#shared/utils/palette'

const props = defineProps<{ item: StudyItem }>()
const emit = defineEmits<{ saved: []; cancel: [] }>()

const { t } = useI18n()
const { snapshot, profile, updateItem } = usePlanner()
const { formatDate } = useUiText()

const CATEGORIES: ItemCategory[] = ['homework', 'next_day_prep', 'exam_prep']
const form = reactive({ subject: props.item.subject, category: props.item.category as ItemCategory, examId: props.item.examId as number | null })
const busy = ref(false)
const listId = `meta-subjects-${props.item.id}`

const subjectOptions = computed(() => {
  const base = profile.value?.subjects?.length ? profile.value.subjects : [...DEFAULT_SUBJECTS]
  return [...new Set([...base, ...(snapshot.value?.exams.map((e) => e.subject) ?? [])])]
})

watch(
  () => form.examId,
  (id) => {
    if (id != null) {
      form.category = 'exam_prep'
      const ex = snapshot.value?.exams.find((e) => e.id === id)
      if (ex) form.subject = ex.subject
    }
  }
)

async function save() {
  if (busy.value) return
  const subject = form.subject.trim()
  if (!subject) return
  const patch: { subject?: string; category?: ItemCategory; examId?: number | null } = {}
  if (subject !== props.item.subject) patch.subject = subject
  if (form.category !== props.item.category) patch.category = form.category
  if (form.examId !== props.item.examId) patch.examId = form.examId
  if (Object.keys(patch).length === 0) {
    emit('cancel')
    return
  }
  busy.value = true
  const ok = await updateItem(props.item, patch)
  busy.value = false
  if (ok) emit('saved')
}
</script>

<template>
  <form class="grid gap-2 rounded-2xl bg-white/70 p-2 dark:bg-slate-800/60" @submit.prevent="save" @keydown.esc="emit('cancel')">
    <input v-model="form.subject" class="input" :list="listId" :placeholder="t('ui.add.subject')" :aria-label="t('ui.add.subject')" />
    <datalist :id="listId"><option v-for="s in subjectOptions" :key="s" :value="s" /></datalist>
    <div class="grid grid-cols-2 gap-2">
      <select v-model="form.category" class="input" :aria-label="t('ui.add.category')">
        <option v-for="c in CATEGORIES" :key="c" :value="c">{{ t(`ui.category.${c}`) }}</option>
      </select>
      <select v-model="form.examId" class="input" :aria-label="t('ui.add.exam')">
        <option :value="null">{{ t('ui.item.noExam') }}</option>
        <option v-for="e in snapshot?.exams ?? []" :key="e.id" :value="e.id">{{ e.subject }}: {{ e.title }} ({{ formatDate(e.examDate) }})</option>
      </select>
    </div>
    <div class="flex gap-2">
      <button class="btn btn-primary !min-h-10 !px-3 text-xs" type="submit" :disabled="busy || !form.subject.trim()">{{ t('ui.save') }}</button>
      <button class="btn btn-soft !min-h-10 !px-3 text-xs" type="button" @click="emit('cancel')">{{ t('ui.cancel') }}</button>
    </div>
  </form>
</template>
