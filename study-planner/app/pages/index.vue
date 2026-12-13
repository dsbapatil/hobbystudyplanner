<script setup lang="ts">
const { t } = useI18n()
const { status, loadError, init, dispatch } = usePlanner()
const { errorText } = useUiText()
const showExams = ref(false)

onMounted(init)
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
      <div class="mb-3 flex justify-end gap-2">
        <button class="btn btn-soft" @click="dispatch({ source: 'human', type: 'add_exam_clicked' })">{{ t('ui.assistant.addExam') }}</button>
        <button class="btn btn-soft" @click="showExams = true">{{ t('ui.exams.open') }}</button>
      </div>
      <DailyCheckinCard class="mb-4" />
      <SurfaceRenderer />
      <CornerAssistant />
      <ExamManager :open="showExams" @close="showExams = false" />
    </template>
  </div>
</template>
