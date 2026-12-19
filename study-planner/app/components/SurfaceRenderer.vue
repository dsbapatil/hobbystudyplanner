<script setup lang="ts">
import type { ComponentName } from '#shared/ui/components'
import { overdueExamPrep } from '#shared/utils/home'
import AgendaOptions from './AgendaOptions.vue'
import ExamManager from './ExamManager.vue'
import ProfileCard from './ProfileCard.vue'
import RichNoteView from './RichNoteView.vue'
import SpecialDayCard from './SpecialDayCard.vue'
import TaskBookCard from './TaskBookCard.vue'
import Calendar from './widgets/Calendar.vue'
import ExamProgressCard from './widgets/ExamProgressCard.vue'
import DayChecklist from './widgets/DayChecklist.vue'

// The closed list of 9 reference-only components (04-components.md)
const SCREEN_COMPONENTS: Record<ComponentName, Component> = {
  Calendar,
  DayChecklist,
  ExamProgressCard,
  ExamManager,
  AgendaOptions,
  TaskBookCard,
  RichNoteView,
  SpecialDayCard,
  ProfileCard
}

const { t } = useI18n()
const { snapshot, home, activeScreen, resetScreen, dispatch, catchUp } = usePlanner()
const { tt } = useUiText()

const customScreen = computed(() =>
  activeScreen.value && activeScreen.value.layout !== 'default' && activeScreen.value.layout !== 'modal'
    ? activeScreen.value
    : null
)

const bannerText = computed(() => {
  const b = activeScreen.value?.banner
  if (b) return 'text' in b ? b.text : tt(b)
  return tt(home.value?.banner)
})

const dismissed = ref('')
const showBanner = computed(() => bannerText.value !== '' && dismissed.value !== bannerText.value)
const canCatchUp = computed(() => !customScreen.value && !!snapshot.value && overdueExamPrep(snapshot.value).length > 0)
const catchingUp = ref(false)

async function runCatchUp() {
  catchingUp.value = true
  await catchUp()
  catchingUp.value = false
}
</script>

<template>
  <div v-if="home" class="space-y-4">
    <Transition name="widget">
      <div
        v-if="showBanner"
        :key="bannerText"
        class="flex flex-wrap items-center gap-3 rounded-3xl bg-indigo-50 p-4 text-indigo-900 ring-1 ring-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-100 dark:ring-indigo-800"
        role="status"
      >
        <p class="flex-1 text-sm font-medium sm:text-base">{{ bannerText }}</p>
        <button
          v-if="canCatchUp"
          class="btn btn-primary !min-h-11 !px-3 text-xs"
          type="button"
          :disabled="catchingUp"
          @click="runCatchUp"
        >
          {{ t('ui.surface.catchUp') }}
        </button>
        <button
          v-else-if="customScreen"
          class="btn btn-soft !min-h-11 !px-3 text-xs"
          type="button"
          @click="resetScreen(); dispatch({ type: 'reset' })"
        >
          {{ t('ui.surface.usualView') }}
        </button>
        <button class="btn btn-soft !min-h-11 !px-3" :aria-label="t('ui.dismiss')" @click="dismissed = bannerText">✕</button>
      </div>
    </Transition>

    <!-- Custom Screen layouts (05-layouts.md): single, side_by_side, stacked -->
    <template v-if="customScreen">
      <div class="flex justify-end">
        <button class="btn btn-soft !min-h-10 !px-3 text-xs" type="button" @click="resetScreen()">
          {{ t('ui.surface.usualView') }}
        </button>
      </div>
      <div
        :class="
          customScreen.layout === 'side_by_side'
            ? 'grid gap-4 lg:grid-cols-2 lg:items-start'
            : customScreen.layout === 'single'
              ? 'mx-auto max-w-2xl'
              : 'mx-auto max-w-2xl space-y-4'
        "
      >
        <component
          :is="SCREEN_COMPONENTS[spec.name]"
          v-for="spec in customScreen.components"
          :key="spec.name"
          v-bind="spec.props"
        />
      </div>
    </template>

    <!-- Default layout: today's checklist (65%) beside what's coming up (35%) -->
    <div v-else class="grid gap-4 lg:grid-cols-[minmax(0,65fr)_minmax(0,35fr)] lg:items-start">
      <DayChecklist :date="home.focusDate" />
      <UpcomingCard />
    </div>
  </div>
</template>
