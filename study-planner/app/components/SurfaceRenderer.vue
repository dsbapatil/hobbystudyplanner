<script setup lang="ts">
import { overdueExamPrep } from '#shared/utils/home'
import DayChecklist from './widgets/DayChecklist.vue'

const { t } = useI18n()
const { snapshot, home, catchUp } = usePlanner()
const { tt } = useUiText()

const bannerText = computed(() => tt(home.value?.banner))

const dismissed = ref('')
const showBanner = computed(() => bannerText.value !== '' && dismissed.value !== bannerText.value)
const canCatchUp = computed(() => !!snapshot.value && overdueExamPrep(snapshot.value).length > 0)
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
        <button class="btn btn-soft !min-h-11 !px-3" :aria-label="t('ui.dismiss')" @click="dismissed = bannerText">✕</button>
      </div>
    </Transition>

    <!-- Today's checklist (65%) beside what's coming up (35%) -->
    <div class="grid gap-4 lg:grid-cols-[minmax(0,65fr)_minmax(0,35fr)] lg:items-start">
      <DayChecklist :date="home.focusDate" />
      <UpcomingCard />
    </div>
  </div>
</template>
