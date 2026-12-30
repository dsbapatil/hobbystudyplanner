<script setup lang="ts">
const props = defineProps<{ code: string; label?: string }>()
const emit = defineEmits<{ update: [code: string]; remove: [] }>()

const showRaw = ref(false)
const svgHtml = ref('')
const renderErr = ref(false)

async function draw() {
  if (!import.meta.client || !props.code.trim()) return
  renderErr.value = false
  try {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'strict' })
    const id = `mmd-${Math.random().toString(36).slice(2, 9)}`
    const { svg } = await mermaid.render(id, props.code.trim())
    svgHtml.value = svg
  } catch {
    // Fixed text: the library's own message quotes the student's note.
    reportClientError('render', 'diagram could not be drawn')
    renderErr.value = true
    svgHtml.value = ''
  }
}

watch(() => props.code, draw, { immediate: true })
onMounted(draw)
</script>

<template>
  <div class="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-3 dark:border-emerald-800 dark:bg-emerald-950/25">
    <div class="mb-2 flex items-center justify-between gap-2">
      <span class="text-xs font-bold text-emerald-700 dark:text-emerald-300">◇ {{ label || 'Diagram' }}</span>
      <div class="flex items-center gap-1">
        <button class="rounded-lg px-2 py-0.5 text-[11px] font-semibold text-slate-500 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-slate-800" type="button" @click="showRaw = !showRaw">
          {{ showRaw ? 'Done' : 'Edit' }}
        </button>
        <button class="rounded-lg px-2 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-100 dark:text-rose-300 dark:hover:bg-rose-900/40" type="button" @click="emit('remove')">
          ✕
        </button>
      </div>
    </div>
    <div v-if="svgHtml" class="flex justify-center overflow-x-auto rounded-xl bg-white/80 p-2 dark:bg-slate-900/60" v-html="svgHtml" />
    <p v-else-if="renderErr" class="text-xs text-rose-600 dark:text-rose-300">Could not draw this diagram — click Edit or ask AI to redraw it.</p>
    <textarea
      v-if="showRaw"
      :value="code"
      class="input mt-2 min-h-24 font-mono text-xs"
      @input="emit('update', ($event.target as HTMLTextAreaElement).value)"
    />
  </div>
</template>
