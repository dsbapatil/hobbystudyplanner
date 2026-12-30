<script setup lang="ts">
import type { StudentMemory } from '#shared/types/planner'
import { ApiError } from '~/composables/useApi'

const { t } = useI18n()
const api = useApi()
const { notify } = usePlanner()
const { errorText } = useUiText()

const memories = ref<StudentMemory[]>([])
const loading = ref(true)
const removingId = ref<number | null>(null)

async function load() {
  loading.value = true
  try {
    const res = await api.listMemories()
    memories.value = res.memories
  } catch (e) {
    reportClientError('caught', e)
    memories.value = []
  } finally {
    loading.value = false
  }
}

async function deleteSavedMemory(id: number) {
  if (removingId.value != null) return
  removingId.value = id
  try {
    await api.deleteMemory(id)
    memories.value = memories.value.filter((m) => m.id !== id)
    notify(t('ui.profile.memoryRemoved'))
  } catch (e) {
    reportClientError('caught', e)
    notify(errorText(e instanceof ApiError ? e.code : 'network'))
  } finally {
    removingId.value = null
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <section class="card space-y-2">
    <h2 class="text-lg font-bold">{{ t('ui.profile.memories') }}</h2>
    <p class="text-xs text-slate-500 dark:text-slate-400">{{ t('ui.profile.memoriesHint') }}</p>
    <div v-if="loading" class="h-12 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" aria-busy="true" />
    <p v-else-if="memories.length === 0" class="text-xs italic text-slate-400">{{ t('ui.profile.memoriesEmpty') }}</p>
    <ul v-else class="space-y-1.5">
      <li v-for="m in memories" :key="m.id" class="flex items-start justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800/70">
        <div class="space-y-0.5">
          <span class="inline-block rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-200">
            {{ t(`ui.profile.memoryCat.${m.category}`) }}
          </span>
          <p class="text-slate-700 dark:text-slate-200">{{ m.content }}</p>
        </div>
        <button
          type="button"
          class="shrink-0 rounded-full px-1.5 py-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700"
          :disabled="removingId === m.id"
          :aria-label="t('ui.remove')"
          @click="deleteSavedMemory(m.id)"
        >
          ✕
        </button>
      </li>
    </ul>
  </section>
</template>
