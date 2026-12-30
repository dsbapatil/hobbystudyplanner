<script setup lang="ts">
import 'katex/dist/katex.min.css'
import katex from 'katex'

const props = defineProps<{ latex: string; label?: string }>()
const emit = defineEmits<{ update: [latex: string]; remove: [] }>()

const showRaw = ref(false)
const rendered = computed(() => {
  try {
    return katex.renderToString(props.latex.trim(), { displayMode: true, throwOnError: false })
  } catch {
    reportClientError('render', 'formula could not be drawn')
    return `<code>${props.latex}</code>`
  }
})
</script>

<template>
  <div class="rounded-2xl border border-indigo-200 bg-indigo-50/50 p-3 dark:border-indigo-800 dark:bg-indigo-950/30">
    <div class="mb-1 flex items-center justify-between gap-2">
      <span class="text-xs font-bold text-indigo-700 dark:text-indigo-300">∑ {{ label || 'Formula' }}</span>
      <div class="flex items-center gap-1">
        <button class="rounded-lg px-2 py-0.5 text-[11px] font-semibold text-slate-500 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-slate-800" type="button" @click="showRaw = !showRaw">
          {{ showRaw ? 'Done' : 'Edit' }}
        </button>
        <button class="rounded-lg px-2 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-100 dark:text-rose-300 dark:hover:bg-rose-900/40" type="button" @click="emit('remove')">
          ✕
        </button>
      </div>
    </div>
    <div class="overflow-x-auto py-1 text-center text-slate-900 dark:text-slate-100" v-html="rendered" />
    <input
      v-if="showRaw"
      :value="latex"
      class="input mt-2 !min-h-9 font-mono text-xs"
      @input="emit('update', ($event.target as HTMLInputElement).value)"
    />
  </div>
</template>
