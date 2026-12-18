<script setup lang="ts">
const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const { snapshot, today, updateExam, removeExam } = usePlanner()
const { formatDate } = useUiText()

const edits = reactive<Record<number, { title: string; subject: string; color: string; examDate: string }>>({})
const busyId = ref<number | null>(null)
const HEX_RE = /^#[0-9a-fA-F]{6}$/

watch(
  () => [props.open, snapshot.value?.exams] as const,
  () => {
    for (const e of snapshot.value?.exams ?? []) edits[e.id] = { title: e.title, subject: e.subject, color: e.color, examDate: e.examDate }
  },
  { immediate: true, deep: true }
)

const exams = computed(() => [...(snapshot.value?.exams ?? [])].sort((a, b) => a.examDate.localeCompare(b.examDate)))

async function save(id: number) {
  const e = edits[id]
  const orig = snapshot.value?.exams.find((x) => x.id === id)
  if (!e || !orig) return
  busyId.value = id
  const ok = await updateExam(id, {
    title: e.title.trim() && e.title.trim() !== orig.title ? e.title.trim() : undefined,
    subject: e.subject.trim() && e.subject.trim() !== orig.subject ? e.subject.trim() : undefined,
    color: HEX_RE.test(e.color) && e.color.toLowerCase() !== orig.color.toLowerCase() ? e.color : undefined,
    examDate: e.examDate && e.examDate !== orig.examDate ? e.examDate : undefined
  })
  busyId.value = null
  // Cancelled or not saved: show the exam as it really is.
  if (!ok) edits[id] = { title: orig.title, subject: orig.subject, color: orig.color, examDate: orig.examDate }
}

async function remove(id: number) {
  if (!window.confirm(t('ui.exams.confirmDelete'))) return
  busyId.value = id
  await removeExam(id)
  busyId.value = null
}
</script>

<template>
  <Transition name="modal">
    <div v-if="open" class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center" @click.self="emit('close')">
      <div class="card max-h-[85vh] w-full max-w-lg space-y-3 overflow-y-auto" role="dialog" aria-modal="true">
        <div class="flex items-center justify-between">
          <h2 class="text-lg font-bold">{{ t('ui.exams.title') }}</h2>
          <button class="btn btn-soft !px-3" :aria-label="t('ui.close')" @click="emit('close')">✕</button>
        </div>
        <p v-if="exams.length === 0" class="py-4 text-center text-slate-500">{{ t('ui.exams.empty') }}</p>
        <div v-for="e in exams" :key="e.id" class="space-y-2 rounded-2xl border-l-8 bg-slate-50 p-3 dark:bg-slate-900/40" :style="{ borderLeftColor: e.color }">
          <p class="text-xs font-bold uppercase text-slate-500">{{ e.subject }} · {{ formatDate(e.examDate) }}</p>
          <input v-if="edits[e.id]" v-model="edits[e.id]!.title" class="input" :aria-label="t('ui.draft.examTitle')" />
          <div v-if="edits[e.id]" class="flex gap-2">
            <input v-model="edits[e.id]!.subject" class="input min-w-0 flex-1" :aria-label="t('ui.draft.subject')" />
            <input v-model="edits[e.id]!.color" type="color" class="h-11 w-14 shrink-0 cursor-pointer rounded-xl border border-slate-300 bg-transparent p-1 dark:border-slate-600" :aria-label="t('ui.exams.color')" />
          </div>
          <div class="flex flex-wrap gap-2">
            <input v-if="edits[e.id]" v-model="edits[e.id]!.examDate" type="date" class="input !w-auto flex-1" :min="today" :aria-label="t('ui.draft.examDate')" />
            <button class="btn btn-primary" :disabled="busyId === e.id" @click="save(e.id)">{{ t('ui.save') }}</button>
            <button class="btn btn-danger" :disabled="busyId === e.id" @click="remove(e.id)">{{ t('ui.remove') }}</button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
