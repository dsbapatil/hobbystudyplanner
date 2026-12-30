<script setup lang="ts">
import type { AdminReview } from '~/composables/useAdminApi'

const { getReview, runReview, errorText, formatTime } = useAdminApi()

const review = ref<AdminReview | null>(null)
const picked = ref(0)
const busy = ref(false)
const error = ref('')
const message = ref('')
const report = computed(() => review.value?.reports[picked.value] ?? null)

async function load() {
  try {
    review.value = await getReview()
    picked.value = 0
  } catch (e) {
    reportClientError('caught', e)
    error.value = errorText(e)
  }
}

async function runNow() {
  if (busy.value) return
  busy.value = true
  error.value = message.value = ''
  try {
    const { outcome } = await runReview()
    if (outcome === 'nothing_new') message.value = 'No new chats since the last report.'
    await load()
  } catch (e) {
    reportClientError('caught', e)
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="space-y-4">
    <section class="card space-y-4" :aria-busy="busy">
      <div class="flex flex-wrap items-center gap-3">
        <h1 class="text-xl font-bold">How Levi is doing</h1>
        <button class="btn btn-primary ml-auto" type="button" :disabled="busy" @click="runNow">{{ busy ? 'Reading the chats…' : 'Run now' }}</button>
      </div>
      <p class="text-sm text-slate-600">
        Made once a day, when a student first uses the planner. A report takes one AI call, a day without chats none.
        <template v-if="review?.reviewedTo">Read up to {{ formatTime(review.reviewedTo) }}.</template>
      </p>
      <p v-if="error" class="text-sm font-medium text-rose-600" role="alert">{{ error }}</p>
      <p v-else-if="review?.lastError" class="text-sm font-medium text-rose-600">The last run failed ({{ review.lastError }}). It tries again later by itself.</p>
      <p v-if="message" class="text-sm text-slate-600" role="status">{{ message }}</p>

      <p v-if="!review && !error" class="text-slate-500">Loading…</p>
      <p v-else-if="review && !report" class="text-slate-500">No report yet.</p>
      <template v-if="review && report">
        <label v-if="review.reports.length > 1" class="block text-sm font-semibold">
          Report
          <select v-model.number="picked" class="input mt-1 !w-auto">
            <option v-for="(r, i) in review.reports" :key="r.createdAt" :value="i">{{ formatTime(r.createdAt) }}</option>
          </select>
        </label>
        <p class="text-xs text-slate-500">{{ formatTime(report.since) }} to {{ formatTime(report.until) }}</p>
        <p>{{ report.summary }}</p>

        <h2 class="font-bold">What could be better</h2>
        <p v-if="!report.findings.length" class="text-slate-500">Nothing found.</p>
        <ol v-else class="space-y-3">
          <li v-for="f in report.findings" :key="f.title" class="space-y-1 rounded-2xl p-3 ring-1 ring-slate-200">
            <p class="font-semibold">{{ f.title }} <span class="text-sm font-normal text-slate-500">({{ f.area }}, {{ f.times }}x)</span></p>
            <p v-if="f.example" class="text-sm text-slate-600">Example: {{ f.example }}</p>
            <p class="text-sm"><strong>Suggestion:</strong> {{ f.suggestion }}</p>
          </li>
        </ol>

        <template v-if="report.goingWell.length">
          <h2 class="font-bold">Going well</h2>
          <ul class="list-disc space-y-1 pl-5 text-sm"><li v-for="g in report.goingWell" :key="g">{{ g }}</li></ul>
        </template>

        <h2 class="font-bold">Numbers</h2>
        <ul class="space-y-1 text-sm">
          <li>{{ report.stats.chats }} chats, {{ report.stats.messages }} messages, {{ report.stats.checkins }} check-ins (the newest {{ report.stats.read }} were read)</li>
          <li>Logged problems: {{ report.stats.issueCounts.map((c) => `${c.category} ${c.count}x`).join(', ') || 'none' }}</li>
          <li>Failed AI calls: {{ report.stats.errorCounts.map((c) => `${c.source} ${c.code} ${c.count}x`).join(', ') || 'none' }}</li>
          <li>Failed tools: {{ report.stats.failedTools.map((c) => `${c.tool} ${c.count}x`).join(', ') || 'none' }}</li>
        </ul>
      </template>
    </section>

    <section class="card space-y-4">
      <h2 class="text-xl font-bold">Logged problems</h2>
      <p class="text-sm text-slate-600">Moments when a chat went wrong, newest first. Levi reports some himself, the app notices others. The report above reads these too.</p>
      <AdminRows table="agent_issues" empty="No problems logged." />
    </section>
  </div>
</template>
