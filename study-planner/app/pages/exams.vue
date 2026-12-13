<script setup lang="ts">
const { t } = useI18n()
const { snapshot, today, status, init, dispatch } = usePlanner()
const showManage = ref(false)

onMounted(async () => {
  if (!snapshot.value && status.value === 'idle') await init()
})

const exams = computed(() => [...(snapshot.value?.exams ?? [])].sort((a, b) => a.examDate.localeCompare(b.examDate)))

function itemsFor(examId: number) {
  return (snapshot.value?.items ?? []).filter((i) => i.examId === examId)
}

const overall = computed(() => {
  const all = (snapshot.value?.items ?? []).filter((i) => i.category === 'exam_prep')
  const done = all.filter((i) => i.status === 'done').length
  return { total: all.length, done, percent: all.length ? Math.round((done / all.length) * 100) : 0 }
})

async function planNewExam() {
  dispatch({ source: 'human', type: 'add_exam_clicked' })
  await navigateTo('/')
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h1 class="text-xl font-bold">{{ t('ui.examDashboard.title') }}</h1>
        <p class="text-sm text-slate-500 dark:text-slate-400">{{ t('ui.examDashboard.subtitle') }}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button v-if="exams.length > 0" class="btn btn-soft" type="button" @click="showManage = true">{{ t('ui.exams.manage') }}</button>
        <button class="btn btn-primary" type="button" @click="planNewExam">{{ t('ui.assistant.addExam') }}</button>
      </div>
    </div>

    <div v-if="exams.length > 0" class="card flex flex-wrap items-center justify-between gap-4">
      <div>
        <p class="text-xs font-bold uppercase text-slate-500 dark:text-slate-400">{{ t('ui.examDashboard.overall') }}</p>
        <p class="text-2xl font-extrabold">{{ overall.done }} / {{ overall.total }} <span class="text-base font-semibold text-indigo-600 dark:text-indigo-300">({{ overall.percent }}%)</span></p>
      </div>
      <div class="h-3 w-full max-w-md overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
        <div class="h-full rounded-full bg-indigo-600 transition-all duration-500" :style="{ width: `${overall.percent}%` }" />
      </div>
    </div>

    <div v-if="exams.length === 0" class="card py-8 text-center space-y-3">
      <p class="text-slate-500 dark:text-slate-400">{{ t('ui.exams.empty') }}</p>
      <button class="btn btn-primary" type="button" @click="planNewExam">{{ t('ui.assistant.addExam') }}</button>
    </div>

    <div class="grid gap-4 lg:grid-cols-2 lg:items-start">
      <ExamProgressCard v-for="exam in exams" :key="exam.id" :exam="exam" :items="itemsFor(exam.id)" :today="today" />
    </div>

    <ExamManager :open="showManage" @close="showManage = false" />
  </div>
</template>
