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
    <h1 class="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
      {{ t('ui.nav.calendar') }}
    </h1>
    <div v-if="status === 'loading' && !snapshot" class="card text-center text-sm text-slate-500">
      {{ t('ui.loading') }}
    </div>
    <div v-else class="grid gap-4 lg:grid-cols-12 lg:items-start">
      <div class="lg:col-span-8">
        <Calendar view="month" />
      </div>
      <div class="lg:col-span-4">
        <SpecialDayCard :date="home?.focusDate" />
      </div>
    </div>
  </div>
</template>
