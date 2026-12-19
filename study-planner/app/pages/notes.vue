<script setup lang="ts">
import { notePreviewText } from '#shared/utils/notes'
import { colorForSubject } from '#shared/utils/palette'
import { isStudyTopic } from '#shared/utils/workload'

// 07-pages.md: Notes page = subject pills + that subject's book (TaskBookCard: topics left, note right).
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { snapshot, status, init, onOpenTarget } = usePlanner()

onMounted(async () => {
  if (!snapshot.value && status.value === 'idle') await init()
})

const subjects = computed(() => {
  const s = snapshot.value
  if (!s) return []
  const names = new Map<string, string>()
  const add = (name: string) => {
    const key = name.toLowerCase()
    if (!names.has(key)) names.set(key, name)
  }
  for (const i of s.items) if (isStudyTopic(i)) add(i.subject)
  for (const tp of s.topics ?? []) if (notePreviewText(tp.studyNote)) add(tp.subject)
  return [...names.values()]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, color: s.exams.find((e) => e.subject === name)?.color ?? colorForSubject(name) }))
})

const picked = ref(typeof route.query.subject === 'string' ? route.query.subject.trim() : '')
const subject = computed(() => subjects.value.find((s) => s.name.toLowerCase() === picked.value.toLowerCase())?.name ?? subjects.value[0]?.name ?? '')

function pick(name: string) {
  picked.value = name
  router.replace({ query: { ...route.query, subject: name } })
}
onOpenTarget('notes', (target) => (picked.value = target.subject))
</script>

<template>
  <div class="space-y-5">
    <h1 class="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">{{ t('ui.notes.pageTitle') }}</h1>

    <p v-if="snapshot && subjects.length === 0" class="card py-8 text-center text-slate-500 dark:text-slate-400">{{ t('ui.notes.empty') }}</p>

    <template v-else-if="subject">
      <div class="flex flex-wrap gap-3" role="tablist" :aria-label="t('ui.notes.pageTitle')">
        <button
          v-for="s in subjects"
          :key="s.name"
          type="button"
          role="tab"
          :aria-selected="s.name === subject"
          class="inline-flex min-h-12 items-center gap-2 rounded-full border-2 px-4 text-sm font-bold transition"
          :class="s.name === subject ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-300 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'"
          @click="pick(s.name)"
        >
          <span class="size-3 rounded-full ring-2 ring-white/70" :style="{ backgroundColor: s.color }" />
          {{ s.name }}
        </button>
      </div>

      <TaskBookCard :key="subject" scope="subject" :subject="subject" />
    </template>
  </div>
</template>
