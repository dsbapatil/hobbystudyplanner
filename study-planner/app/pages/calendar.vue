<script setup lang="ts">
import Calendar from '~/components/widgets/Calendar.vue'

const { t } = useI18n()
const { snapshot, home, status, init } = usePlanner()

onMounted(async () => {
  if (!snapshot.value) await init()
})
</script>

<template>
  <div class="space-y-4">
    <!-- The menu already says Calendar: the space goes to the days. -->
    <h1 class="sr-only">{{ t('ui.nav.calendar') }}</h1>
    <div v-if="status === 'loading' && !snapshot" class="card text-center text-sm text-slate-500">
      {{ t('ui.loading') }}
    </div>
    <div v-else class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
      <div class="min-w-0 lg:h-[calc(100dvh-6rem)] lg:min-h-[36rem]">
        <Calendar view="month" fill />
      </div>
      <div>
        <SpecialDayCard :date="home?.focusDate" />
      </div>
    </div>
  </div>
</template>
