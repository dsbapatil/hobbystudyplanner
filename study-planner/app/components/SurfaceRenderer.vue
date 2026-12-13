<script setup lang="ts">
import type { WidgetId } from '#shared/types/planner'
import CalendarGrid from './widgets/CalendarGrid.vue'
import NextStepCard from './widgets/NextStepCard.vue'
import ReshufflePicker from './widgets/ReshufflePicker.vue'
import SyllabusDraftCard from './widgets/SyllabusDraftCard.vue'
import TodayChecklist from './widgets/TodayChecklist.vue'

// Renders whatever the resolver decided: banner, primary slot, secondary slot.
const WIDGETS: Record<WidgetId, Component> = {
  today_checklist: TodayChecklist,
  next_step_card: NextStepCard,
  reshuffle_picker: ReshufflePicker,
  syllabus_draft: SyllabusDraftCard,
  calendar_grid: CalendarGrid
}

const { t } = useI18n()
const { surface, dispatch } = usePlanner()
const { tt } = useUiText()

const bannerText = computed(() => tt(surface.value?.bannerMessage))
// Dismissing hides the current banner text only; a new banner shows again.
const dismissed = ref('')
const showBanner = computed(() => bannerText.value !== '' && dismissed.value !== bannerText.value)
const singleColumn = computed(() => (surface.value?.secondaryWidgets.length ?? 0) === 0)

function widgetProps(id: WidgetId): Record<string, unknown> {
  const s = surface.value
  if (!s) return {}
  if (id === 'today_checklist') return { date: s.focusDate, subject: s.scope?.subject, examId: s.scope?.examId }
  if (id === 'next_step_card') {
    return {
      date: s.focusDate,
      subject: s.scope?.subject,
      examId: s.scope?.examId,
      spotlightTaskId: s.scope?.spotlightTaskId
    }
  }
  if (id === 'calendar_grid') return { focusExamId: s.scope?.examId, focusSubject: s.scope?.subject }
  return {}
}
</script>

<template>
  <div v-if="surface" class="space-y-4">
    <Transition name="widget">
      <div
        v-if="showBanner"
        :key="bannerText"
        class="flex flex-wrap items-center gap-3 rounded-3xl bg-indigo-50 p-4 text-indigo-900 ring-1 ring-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-100 dark:ring-indigo-800"
        role="status"
      >
        <p class="flex-1 text-sm font-medium sm:text-base">{{ bannerText }}</p>
        <button
          v-if="surface.composed && surface.mode !== 'next_step'"
          class="btn btn-soft !min-h-11 !px-3 text-xs"
          type="button"
          @click="dispatch({ source: 'human', type: 'layout_reset' })"
        >
          {{ t('ui.surface.usualView') }}
        </button>
        <button class="btn btn-soft !min-h-11 !px-3" :aria-label="t('ui.dismiss')" @click="dismissed = bannerText">✕</button>
      </div>
    </Transition>

    <div :class="singleColumn ? 'mx-auto max-w-xl' : 'grid gap-4 lg:grid-cols-2 lg:items-start'">
      <TransitionGroup name="widget" tag="div" class="relative space-y-4">
        <component :is="WIDGETS[id]" v-for="id in surface.primaryWidgets" :key="id" v-bind="widgetProps(id)" />
      </TransitionGroup>
      <TransitionGroup v-if="!singleColumn" name="widget" tag="div" class="relative space-y-4">
        <component :is="WIDGETS[id]" v-for="id in surface.secondaryWidgets" :key="id" v-bind="widgetProps(id)" />
      </TransitionGroup>
    </div>
  </div>
</template>
