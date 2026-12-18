<script setup lang="ts">
// 07-pages.md: Exams page = ExamManager (exam pills) with the picked exam's ExamProgressCard + exam book under it.
const { snapshot, status, init } = usePlanner()

onMounted(async () => {
  if (!snapshot.value && status.value === 'idle') await init()
})
</script>

<template>
  <ExamManager />
</template>
