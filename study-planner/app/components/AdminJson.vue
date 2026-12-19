<script setup lang="ts">
/** Collapsed raw value; the text is only built when opened, because turns can be large. */
const props = defineProps<{ label: string; value: unknown }>()
const open = ref(false)
const text = computed(() => (!open.value ? '' : typeof props.value === 'string' ? props.value : JSON.stringify(props.value, null, 2)))
</script>

<template>
  <details @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary class="cursor-pointer py-1 text-sm font-semibold text-slate-600">{{ label }}</summary>
    <pre class="max-h-96 overflow-auto rounded-xl bg-slate-50 p-3 text-xs whitespace-pre-wrap break-words ring-1 ring-slate-200">{{ text }}</pre>
  </details>
</template>
