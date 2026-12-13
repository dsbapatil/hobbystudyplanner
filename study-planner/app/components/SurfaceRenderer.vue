<script setup lang="ts">
import type { WidgetId } from '#shared/types/planner'
import CalendarGrid from './widgets/CalendarGrid.vue'
import DailyCapacityBar from './widgets/DailyCapacityBar.vue'
import ReshufflePicker from './widgets/ReshufflePicker.vue'
import SyllabusDraftCard from './widgets/SyllabusDraftCard.vue'
import TodayChecklist from './widgets/TodayChecklist.vue'

// Renders whatever the resolver decided: banner, primary slot, secondary slot.
const WIDGETS: Record<WidgetId, Component> = {
  capacity_bar: DailyCapacityBar,
  today_checklist: TodayChecklist,
  reshuffle_picker: ReshufflePicker,
  syllabus_draft: SyllabusDraftCard,
  calendar_grid: CalendarGrid
}

const { t } = useI18n()
const { surface } = usePlanner()
const { tt } = useUiText()

const bannerText = computed(() => tt(surface.value?.bannerMessage))
// Dismissing hides the current banner text only; a new banner shows again.
const dismissed = ref('')
const showBanner = computed(() => bannerText.value !== '' && dismissed.value !== bannerText.value)
</script>

<template>
  <div v-if="surface" class="space-y-4">
    <Transition name="widget">
      <div
        v-if="showBanner"
        :key="bannerText"
        class="flex items-start gap-3 rounded-3xl bg-indigo-50 p-4 text-indigo-900 ring-1 ring-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-100 dark:ring-indigo-800"
        role="status"
      >
        <p class="flex-1 text-sm font-medium sm:text-base">{{ bannerText }}</p>
        <button class="btn btn-soft !min-h-11 !px-3" :aria-label="t('ui.dismiss')" @click="dismissed = bannerText">✕</button>
      </div>
    </Transition>

    <div class="grid gap-4 lg:grid-cols-2 lg:items-start">
      <TransitionGroup name="widget" tag="div" class="relative space-y-4">
        <component :is="WIDGETS[id]" v-for="id in surface.primaryWidgets" :key="id" />
      </TransitionGroup>
      <TransitionGroup name="widget" tag="div" class="relative space-y-4">
        <component :is="WIDGETS[id]" v-for="id in surface.secondaryWidgets" :key="id" />
      </TransitionGroup>
    </div>
  </div>
</template>
