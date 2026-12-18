<script setup lang="ts">
import type { AgendaOption } from '#shared/utils/engine'

// The options the student picks from. Used by Levi's card in the chat and by the sheet for changes made by hand.
const props = defineProps<{
  options: AgendaOption[]
  error?: string
  /** A choice is being saved. */
  busy?: boolean
  /** Choosing is not possible right now; dismissing still is. */
  disabled?: boolean
  dismissLabel: string
  /** Heading when there is nothing to pick between. Defaults to "Levi suggests these changes". */
  title?: string
}>()
const emit = defineEmits<{ apply: [option: AgendaOption, override: boolean]; dismiss: [] }>()

const { t } = useI18n()
const { lineText, warningTexts } = useAgendaText()

const safeOptions = computed(() => [...props.options.filter((o) => !o.needsOverride)].sort((a, b) => Number(b.recommended) - Number(a.recommended)))
const riskyOptions = computed(() => props.options.filter((o) => o.needsOverride))
const selectedId = ref<string | null>(null)
watch(
  () => props.options,
  () => {
    selectedId.value = safeOptions.value[0]?.id ?? null
  },
  { immediate: true }
)
const selectedOption = computed(() => safeOptions.value.find((o) => o.id === selectedId.value) ?? null)
</script>

<template>
  <div class="flex flex-col gap-3">
    <template v-if="options.length">
      <p class="font-bold">{{ safeOptions.length > 1 ? t('ui.assistant.plan.pick') : (title ?? t('ui.assistant.changesTitle')) }}</p>
      <component
        :is="safeOptions.length > 1 ? 'label' : 'div'"
        v-for="o in safeOptions"
        :key="o.id"
        class="block rounded-2xl border-2 bg-white p-3 dark:bg-slate-800"
        :class="[o.id === selectedId ? 'border-indigo-600 dark:border-indigo-400' : 'border-indigo-100 dark:border-slate-600', { 'cursor-pointer': safeOptions.length > 1 }]"
      >
        <span v-if="safeOptions.length > 1" class="mb-1 flex min-h-11 items-center gap-2 font-semibold">
          <input v-model="selectedId" type="radio" name="val-agenda-option" class="size-5 shrink-0" :value="o.id" :disabled="busy" />
          {{ t(o.recommended ? 'ui.assistant.plan.best' : 'ui.assistant.plan.other') }}
        </span>
        <ul class="list-disc space-y-1 pl-5">
          <li v-for="(c, i) in o.changes" :key="i">{{ lineText(c) }}</li>
        </ul>
        <p v-for="w in warningTexts(o)" :key="w" class="mt-2 text-amber-800 dark:text-amber-200">⚠️ {{ w }}</p>
      </component>
      <button v-if="selectedOption" class="btn btn-primary !min-h-11 w-full" type="button" :disabled="busy || disabled" @click="emit('apply', selectedOption, false)">
        {{ t('ui.assistant.plan.apply') }}
      </button>
      <div v-for="o in riskyOptions" :key="o.id" class="space-y-2 rounded-2xl border-2 border-dashed border-amber-300 p-3 dark:border-amber-600">
        <p v-if="safeOptions.length" class="font-semibold">{{ t('ui.assistant.plan.asAsked') }}</p>
        <ul class="list-disc space-y-1 pl-5">
          <li v-for="(c, i) in o.changes" :key="i">{{ lineText(c) }}</li>
        </ul>
        <p v-for="w in warningTexts(o)" :key="w" class="text-amber-800 dark:text-amber-200">⚠️ {{ w }}</p>
        <button class="btn btn-soft !min-h-11 w-full" type="button" :disabled="busy || disabled" @click="emit('apply', o, true)">
          {{ t('ui.assistant.plan.anyway') }}
        </button>
      </div>
    </template>
    <p v-if="error" class="font-medium text-rose-700 dark:text-rose-300" role="alert">{{ error }}</p>
    <button class="btn btn-soft !min-h-11 w-full" type="button" :disabled="busy" @click="emit('dismiss')">{{ dismissLabel }}</button>
  </div>
</template>
