<script setup lang="ts">
const { t } = useI18n()
const { status, loadError, init, dispatch, onOpenTarget } = usePlanner()
const { errorText } = useUiText()

// Home starts on today every time it loads, so a day Levi opens is picked after loading.
let wantedDay = ''
onOpenTarget('day', ({ date }) => (wantedDay = date))
onMounted(async () => {
  await init()
  if (wantedDay) dispatch({ type: 'date_selected', date: wantedDay })
})
</script>

<template>
  <div>
    <div v-if="status === 'idle' || status === 'loading'" class="space-y-4" aria-busy="true">
      <div class="h-16 animate-pulse rounded-3xl bg-slate-200 dark:bg-slate-700" />
      <div class="grid gap-4 lg:grid-cols-2">
        <div class="h-64 animate-pulse rounded-3xl bg-slate-200 dark:bg-slate-700" />
        <div class="h-64 animate-pulse rounded-3xl bg-slate-200 dark:bg-slate-700" />
      </div>
    </div>

    <div v-else-if="status === 'error'" class="card mx-auto max-w-md space-y-3 text-center" role="alert">
      <p class="text-4xl">😕</p>
      <h1 class="text-lg font-bold">{{ t('ui.loadError.title') }}</h1>
      <p class="text-sm text-slate-600 dark:text-slate-300">{{ t('ui.loadError.body') }}</p>
      <p class="text-xs text-slate-400">{{ errorText(loadError) }}</p>
      <button class="btn btn-primary" @click="init">{{ t('ui.retry') }}</button>
    </div>

    <template v-else>
      <DailyCheckinCard class="mb-4" />
      <SurfaceRenderer />
    </template>
  </div>
</template>
