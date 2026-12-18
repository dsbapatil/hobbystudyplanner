<script setup lang="ts">
// Shown only when a change the student made by hand needs a decision (a rule, or other tasks that would move).
const { t } = useI18n()
const { handCard, answerHandCard } = usePlanner()

const cancel = () => answerHandCard(null)

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !handCard.value) return
  // Only close the card, not the dialog it was opened from.
  e.stopImmediatePropagation()
  cancel()
}
onMounted(() => window.addEventListener('keydown', onKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <Transition name="modal">
      <div v-if="handCard" class="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" @click.self="cancel">
        <div
          class="max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-indigo-50 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-[0.9375rem] text-slate-800 shadow-2xl sm:rounded-3xl dark:bg-indigo-950 dark:text-slate-100"
          role="dialog"
          aria-modal="true"
        >
          <AgendaOptions
            :key="handCard.id"
            :options="handCard.options"
            :error="handCard.error"
            :dismiss-label="t('ui.cancel')"
            :title="t('ui.handChange.title')"
            @apply="(option, override) => answerHandCard({ option, override })"
            @dismiss="cancel"
          />
        </div>
      </div>
  </Transition>
</template>
