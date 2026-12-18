<script setup lang="ts">
import type { IsoDate } from '#shared/types/planner'
import type { AgendaOption, ProposeResult } from '#shared/utils/engine'

// One component for every engine proposal (04-components.md):
// - When rendered via a Screen/modal, receives `proposalId` and reads `activeProposal` from usePlanner.
// - When embedded in CornerAssistant chat, receives `options` directly.
const props = defineProps<{
  proposalId?: string
  options?: AgendaOption[]
  status?: ProposeResult['status']
  error?: string
  busy?: boolean
  disabled?: boolean
  dismissLabel?: string
  title?: string
}>()
const emit = defineEmits<{ apply: [option: AgendaOption]; dates: [dates: IsoDate[]]; dismiss: [] }>()

const { t } = useI18n()
const { today, activeProposal, answerProposal, chatProposal, applyChatProposal, dismissChatProposal } = usePlanner()
const { lineText, warningTexts } = useAgendaText()

const fromStore = computed(() =>
  props.proposalId
    ? (activeProposal.value?.id === props.proposalId ? activeProposal.value : null)
    : (!props.options ? activeProposal.value : null)
)
const fromChat = computed(() => (!fromStore.value && !props.options && !props.proposalId ? chatProposal.value : null))
const effectiveOptions = computed(() => fromStore.value?.options ?? fromChat.value?.options ?? props.options ?? [])
const effectiveStatus = computed(() => fromStore.value?.status ?? props.status ?? 'OPTIONS')
const effectiveError = computed(() => fromStore.value?.error ?? fromChat.value?.error ?? props.error ?? '')
const effectiveBusy = computed(() => Boolean(props.busy || fromChat.value?.busy))
const effectiveTitle = computed(() => fromStore.value?.title ?? props.title)
const effectiveDismiss = computed(() => props.dismissLabel ?? t('ui.cancel'))

const sortedOptions = computed(() => [...effectiveOptions.value].sort((a, b) => Number(b.recommended) - Number(a.recommended)))
const selectedId = ref<string | null>(null)
const pickedDate = ref<IsoDate>('')

watch(
  effectiveOptions,
  () => {
    selectedId.value = sortedOptions.value[0]?.id ?? null
  },
  { immediate: true }
)
const selectedOption = computed(() => sortedOptions.value.find((o) => o.id === selectedId.value) ?? null)

function choose(option: AgendaOption) {
  if (fromStore.value) answerProposal({ option })
  else if (fromChat.value) applyChatProposal(option)
  else emit('apply', option)
}

function submitDate() {
  if (!pickedDate.value) return
  if (fromStore.value) answerProposal({ dates: [pickedDate.value] })
  else emit('dates', [pickedDate.value])
}

function dismiss() {
  if (fromStore.value) answerProposal(null)
  else if (fromChat.value) dismissChatProposal()
  else emit('dismiss')
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <template v-if="effectiveStatus === 'NEEDS_DATES' && !sortedOptions.length">
      <p class="font-bold">{{ effectiveTitle ?? t('ui.assistant.changesTitle') }}</p>
      <p class="text-sm text-slate-600 dark:text-slate-300">{{ t('ui.handChange.needsDates') }}</p>
      <div class="flex flex-wrap gap-2">
        <input v-model="pickedDate" type="date" class="input flex-1" :min="today" />
        <button class="btn btn-primary !min-h-11" type="button" :disabled="effectiveBusy || !pickedDate" @click="submitDate">
          {{ t('ui.save') }}
        </button>
      </div>
    </template>

    <template v-else-if="sortedOptions.length">
      <p class="font-bold">{{ sortedOptions.length > 1 ? t('ui.assistant.plan.pick') : (effectiveTitle ?? t('ui.assistant.changesTitle')) }}</p>
      <component
        :is="sortedOptions.length > 1 ? 'label' : 'div'"
        v-for="(o, idx) in sortedOptions"
        :key="o.id"
        class="block rounded-2xl border-2 bg-white p-3 dark:bg-slate-800"
        :class="[o.id === selectedId ? 'border-indigo-600 dark:border-indigo-400' : 'border-indigo-100 dark:border-slate-600', { 'cursor-pointer': sortedOptions.length > 1 }]"
      >
        <div class="mb-1 flex flex-wrap items-center justify-between gap-2">
          <span v-if="sortedOptions.length > 1" class="flex min-h-10 items-center gap-2 font-semibold">
            <input v-model="selectedId" type="radio" name="val-agenda-option" class="size-5 shrink-0" :value="o.id" :disabled="effectiveBusy" />
            <span>{{ t('ui.assistant.plan.option', { n: idx + 1 }) }}</span>
            <span v-if="o.recommended" class="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-bold text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-200">
              {{ t('ui.assistant.plan.best') }}
            </span>
          </span>
          <div v-if="o.impact?.usesExtended || o.impact?.usesMax" class="flex flex-wrap gap-1.5 text-xs font-bold">
            <span v-if="o.impact.usesExtended" class="rounded-full bg-amber-100 px-2.5 py-0.5 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
              {{ t('ui.session.extended') }}
            </span>
            <span v-if="o.impact.usesMax" class="rounded-full bg-rose-100 px-2.5 py-0.5 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200">
              {{ t('ui.session.max') }}
            </span>
          </div>
        </div>
        <ul class="list-disc space-y-1 pl-5 text-sm">
          <li v-for="(c, i) in o.changes" :key="i">{{ lineText(c) }}</li>
        </ul>
        <p v-for="w in warningTexts(o)" :key="w" class="mt-2 text-sm text-amber-800 dark:text-amber-200">⚠️ {{ w }}</p>
      </component>
      <button v-if="selectedOption" class="btn btn-primary !min-h-11 w-full" type="button" :disabled="effectiveBusy || disabled" @click="choose(selectedOption)">
        {{ t('ui.assistant.plan.apply') }}
      </button>
    </template>

    <p v-if="effectiveError" class="font-medium text-rose-700 dark:text-rose-300" role="alert">{{ effectiveError }}</p>
    <button class="btn btn-soft !min-h-11 w-full" type="button" :disabled="effectiveBusy" @click="dismiss">{{ effectiveDismiss }}</button>
  </div>
</template>
