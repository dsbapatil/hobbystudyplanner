<script setup lang="ts">
defineProps<{ offset: number; count: number; pageSize: number; hasMore: boolean; disabled?: boolean }>()
const emit = defineEmits<{ go: [offset: number] }>()
</script>

<template>
  <div class="flex items-center gap-2 text-sm text-slate-600">
    <button class="btn btn-soft" type="button" :disabled="disabled || offset === 0" @click="emit('go', Math.max(0, offset - pageSize))">← Back</button>
    <button class="btn btn-soft" type="button" :disabled="disabled || !hasMore" @click="emit('go', offset + pageSize)">Next →</button>
    <span v-if="count">{{ offset + 1 }}–{{ offset + count }}</span>
  </div>
</template>
