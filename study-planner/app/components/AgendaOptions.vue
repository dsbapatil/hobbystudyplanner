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
const { lineText, warningTexts, shownChanges } = useAgendaText()
const levi = useLeviExplain()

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
/** The day shown in the calendar; the day list of the picked option sets it too. */
const focusDay = ref<string | null>(null)
watch(selectedId, () => {
  focusDay.value = null
})
/** The day-by-day list and calendar stay folded away: the short card and Levi's words are enough to choose. */
const showDetails = ref(false)

const SHORT_LINES = 2
/** What every option does (usually the request itself): shown once above the options, not on each card. */
const commonLines = computed(() => {
  if (sortedOptions.value.length < 2) return [] as string[]
  const [first, ...rest] = sortedOptions.value.map((o) => shownChanges(o).map(lineText))
  return first!.filter((l) => rest.every((r) => r.includes(l)))
})
const ownLines = (o: AgendaOption) => {
  const own = shownChanges(o).map(lineText).filter((l) => !commonLines.value.includes(l))
  return own.length ? own : shownChanges(o).map(lineText)
}
const shortLines = (o: AgendaOption) => ownLines(o).slice(0, SHORT_LINES)
const moreCount = (o: AgendaOption) => Math.max(0, ownLines(o).length - SHORT_LINES)

// In the chat Levi already talks about the card; in the modal he explains it here.
watch(
  () => (fromStore.value ? fromStore.value.options : null),
  (options) => {
    if (options?.length) void levi.explain(options)
    else levi.cancel()
  },
  { immediate: true }
)
onBeforeUnmount(levi.cancel)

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
  <div class="@container flex flex-col gap-3">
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
      <div v-if="levi.loading.value || levi.text.value" class="flex items-end gap-2" aria-live="polite">
        <span class="size-11 shrink-0"><ValMascot :mood="levi.loading.value ? 'thinking' : 'happy'" /></span>
        <p v-if="levi.loading.value" class="val-bubble-val flex items-center gap-2 !text-sm !text-slate-600 dark:!text-slate-300">
          <span class="flex shrink-0 items-center gap-1" aria-hidden="true">
            <span class="inline-block size-2 rounded-full bg-indigo-500 motion-safe:animate-bounce" />
            <span class="inline-block size-2 rounded-full bg-indigo-500 motion-safe:animate-bounce [animation-delay:150ms]" />
            <span class="inline-block size-2 rounded-full bg-indigo-500 motion-safe:animate-bounce [animation-delay:300ms]" />
          </span>
          <span>{{ t('ui.assistant.plan.leviThinking') }}</span>
        </p>
        <p v-else class="val-bubble-val whitespace-pre-line">{{ levi.text.value }}</p>
      </div>

      <div class="grid gap-4 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div class="flex min-w-0 flex-col gap-3">
          <p class="font-bold">{{ sortedOptions.length > 1 ? t('ui.assistant.plan.pick') : (effectiveTitle ?? t('ui.assistant.changesTitle')) }}</p>
          <div v-if="commonLines.length" class="rounded-2xl bg-slate-50 p-3 text-sm dark:bg-slate-900/40">
            <p class="font-semibold">{{ t('ui.assistant.plan.allOptions') }}</p>
            <ul class="mt-1 space-y-0.5">
              <li v-for="l in commonLines.slice(0, SHORT_LINES)" :key="l">{{ l }}</li>
              <li v-if="commonLines.length > SHORT_LINES" class="text-slate-500 dark:text-slate-400">{{ t('ui.assistant.plan.more', { count: commonLines.length - SHORT_LINES }) }}</li>
            </ul>
          </div>
          <component
            :is="sortedOptions.length > 1 ? 'label' : 'div'"
            v-for="(o, idx) in sortedOptions"
            :key="o.id"
            class="block rounded-2xl border-2 bg-white p-3 dark:bg-slate-800"
            :class="[o.id === selectedId ? 'border-indigo-600 dark:border-indigo-400' : 'border-indigo-100 dark:border-slate-600', { 'cursor-pointer': sortedOptions.length > 1 }]"
          >
            <div class="mb-1 flex flex-wrap items-center gap-2">
              <span v-if="sortedOptions.length > 1" class="flex min-h-10 items-center gap-2 font-semibold">
                <input v-model="selectedId" type="radio" name="val-agenda-option" class="size-5 shrink-0" :value="o.id" :disabled="effectiveBusy" />
                <span>{{ t('ui.assistant.plan.option', { n: idx + 1 }) }}</span>
              </span>
              <span v-if="o.recommended && sortedOptions.length > 1" class="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-bold text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-200">
                {{ t('ui.assistant.plan.best') }}
              </span>
              <span v-if="o.impact?.usesMax" class="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-bold text-rose-800 dark:bg-rose-900/50 dark:text-rose-200">
                {{ t('ui.session.max') }}
              </span>
              <span v-else-if="o.impact?.usesExtended" class="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
                {{ t('ui.session.extended') }}
              </span>
              <span v-if="warningTexts(o).length" class="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
                ⚠️ {{ t('ui.assistant.plan.check') }}
              </span>
            </div>
            <ul class="space-y-0.5 text-sm">
              <li v-for="(l, i) in shortLines(o)" :key="i">{{ l }}</li>
              <li v-if="moreCount(o)" class="text-slate-500 dark:text-slate-400">{{ t('ui.assistant.plan.more', { count: moreCount(o) }) }}</li>
            </ul>
          </component>

          <template v-if="selectedOption">
            <button class="btn btn-soft !min-h-11 w-full" type="button" :aria-expanded="showDetails" @click="showDetails = !showDetails">
              {{ showDetails ? t('ui.assistant.plan.hideDetails') : t('ui.assistant.plan.details') }}
            </button>
            <div v-if="showDetails" class="space-y-2">
              <ProposalDayList :changes="selectedOption.changes" :selected-day="focusDay" interactive @pick="focusDay = $event">
                <ul class="list-disc space-y-1 pl-5 text-sm">
                  <li v-for="(c, i) in shownChanges(selectedOption)" :key="i">{{ lineText(c) }}</li>
                </ul>
              </ProposalDayList>
              <p v-for="w in warningTexts(selectedOption)" :key="w" class="text-sm text-amber-800 dark:text-amber-200">⚠️ {{ w }}</p>
            </div>
          </template>
        </div>
        <div v-if="selectedOption" class="min-w-0 space-y-2 self-start @3xl:sticky @3xl:top-0">
          <p class="text-xs text-slate-500 dark:text-slate-400">{{ t('ui.preview.pickDay') }}</p>
          <ProposalPreview :key="selectedOption.id" v-model:day="focusDay" :changes="selectedOption.changes" />
        </div>
      </div>
      <button v-if="selectedOption" class="btn btn-primary !min-h-11 w-full" type="button" :disabled="effectiveBusy || disabled" @click="choose(selectedOption)">
        {{ t('ui.assistant.plan.apply') }}
      </button>
    </template>

    <p v-if="effectiveError" class="font-medium text-rose-700 dark:text-rose-300" role="alert">{{ effectiveError }}</p>
    <button class="btn btn-soft !min-h-11 w-full" type="button" :disabled="effectiveBusy" @click="dismiss">{{ effectiveDismiss }}</button>
  </div>
</template>
