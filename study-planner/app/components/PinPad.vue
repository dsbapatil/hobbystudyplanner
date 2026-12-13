<script setup lang="ts">
const PIN_LENGTH = 4

const props = defineProps<{ modelValue: string; disabled?: boolean; shake?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; complete: [pin: string] }>()
const { t } = useI18n()

function push(d: string) {
  if (props.disabled || props.modelValue.length >= PIN_LENGTH) return
  const next = props.modelValue + d
  emit('update:modelValue', next)
  if (next.length === PIN_LENGTH) emit('complete', next)
}

function back() {
  if (props.disabled || !props.modelValue) return
  emit('update:modelValue', props.modelValue.slice(0, -1))
}

function onKey(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return
  if (e.ctrlKey || e.metaKey || e.altKey) return
  if (/^[0-9]$/.test(e.key)) {
    e.preventDefault()
    push(e.key)
  } else if (e.key === 'Backspace') {
    e.preventDefault()
    back()
  }
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9']
</script>

<template>
  <div class="mx-auto w-full max-w-xs select-none">
    <div
      class="mb-6 flex justify-center gap-4"
      :class="{ 'pin-shake': shake }"
      role="img"
      :aria-label="t('ui.pin.entered', { count: modelValue.length, total: PIN_LENGTH })"
    >
      <span
        v-for="i in PIN_LENGTH"
        :key="i"
        class="h-4 w-4 rounded-full border-2 transition"
        :class="modelValue.length >= i ? 'border-indigo-600 bg-indigo-600 dark:border-indigo-300 dark:bg-indigo-300' : 'border-slate-400 dark:border-slate-500'"
      />
    </div>
    <div class="grid grid-cols-3 gap-3" role="group" :aria-label="t('ui.pin.keypad')">
      <button
        v-for="k in keys"
        :key="k"
        type="button"
        class="btn btn-soft !min-h-16 text-2xl font-bold"
        :disabled="disabled"
        :aria-label="k"
        @click="push(k)"
      >
        {{ k }}
      </button>
      <span aria-hidden="true" />
      <button type="button" class="btn btn-soft !min-h-16 text-2xl font-bold" :disabled="disabled" aria-label="0" @click="push('0')">0</button>
      <button type="button" class="btn btn-soft !min-h-16 text-2xl" :disabled="disabled || !modelValue" :aria-label="t('ui.pin.backspace')" @click="back">⌫</button>
    </div>
  </div>
</template>

<style scoped>
.pin-shake { animation: pin-shake 0.4s ease; }
@keyframes pin-shake {
  0%, 100% { transform: translateX(0); }
  20% { transform: translateX(-10px); }
  40% { transform: translateX(10px); }
  60% { transform: translateX(-6px); }
  80% { transform: translateX(6px); }
}
@media (prefers-reduced-motion: reduce) {
  .pin-shake { animation: none; }
}
</style>
