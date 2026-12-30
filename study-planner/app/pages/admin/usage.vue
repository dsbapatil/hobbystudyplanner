<script setup lang="ts">
import type { AdminUsage } from '~/composables/useAdminApi'

const { getUsage, saveLimits, errorText } = useAdminApi()

const FEATURES: Record<string, string> = {
  chat: 'Levi chat',
  checkin: 'Daily check-in',
  note_buttons: 'Note buttons',
  revision_summary: 'Revision summary',
  daily_review: 'Levi report'
}

const data = ref<AdminUsage | null>(null)
const form = reactive({ monthlyBudget: 0, pauseAtBudget: false, perDay: 0 })
const busy = ref(false)
const error = ref('')
const notice = ref('')

const report = computed(() => data.value?.report ?? null)
const share = computed(() => {
  const budget = data.value?.limits.monthlyBudget ?? 0
  return budget > 0 ? (report.value?.month.cost ?? 0) / budget : 1
})
const highest = computed(() => Math.max(...(report.value?.byDay.map((d) => d.cost) ?? []), 0.0001))
const usd = (n: number) => `$${n.toFixed(n < 0.1 ? 4 : 2)}`
const num = (n: number) => n.toLocaleString('en-GB')
const valid = computed(() => Number.isFinite(form.monthlyBudget) && form.monthlyBudget >= 0 && Number.isInteger(form.perDay) && form.perDay >= 0)

async function run(work: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = notice.value = ''
  try {
    await work()
  } catch (e) {
    reportClientError('caught', e)
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

const load = () =>
  run(async () => {
    data.value = await getUsage()
    Object.assign(form, data.value.limits)
  })

const save = () =>
  run(async () => {
    const { limits } = await saveLimits({ ...form })
    data.value = { ...data.value!, limits }
    notice.value = 'Saved.'
  })

onMounted(load)
</script>

<template>
  <div class="space-y-4" :aria-busy="busy">
    <p v-if="error" class="text-sm font-medium text-rose-600" role="alert">{{ error }}</p>
    <p v-if="!data && !error" class="text-slate-500">Loading…</p>
    <p v-if="data && !report" class="card text-sm">Nothing is counted yet: the database needs the new table <code>ai_usage</code> (npm run db:migrate).</p>

    <template v-if="data && report">
      <section class="card space-y-3">
        <div class="flex flex-wrap items-center gap-3">
          <h1 class="text-xl font-bold">AI usage and cost</h1>
          <button class="btn btn-soft ml-auto" type="button" :disabled="busy" @click="load">Refresh</button>
        </div>
        <dl class="grid gap-3 sm:grid-cols-3">
          <div class="rounded-2xl p-3 ring-1 ring-slate-200">
            <dt class="text-sm text-slate-600">Today</dt>
            <dd class="text-2xl font-bold">{{ usd(report.today.cost) }}</dd>
            <dd class="text-sm text-slate-600">{{ num(report.today.requests) }} requests</dd>
          </div>
          <div class="rounded-2xl p-3 ring-1 ring-slate-200">
            <dt class="text-sm text-slate-600">This month</dt>
            <dd class="text-2xl font-bold">{{ usd(report.month.cost) }}</dd>
            <dd class="text-sm text-slate-600">{{ num(report.month.requests) }} requests, {{ num(report.month.failed) }} failed</dd>
          </div>
          <div class="rounded-2xl p-3 ring-1 ring-slate-200">
            <dt class="text-sm text-slate-600">Whole month at this pace</dt>
            <dd class="text-2xl font-bold">{{ usd(report.monthForecast) }}</dd>
          </div>
        </dl>
        <div>
          <p class="text-sm" :class="share >= 0.8 ? 'font-semibold text-rose-700' : 'text-slate-600'">
            {{ Math.round(share * 100) }}% of the budget of ${{ data.limits.monthlyBudget }}.
            <template v-if="share >= 1">{{ data.limits.pauseAtBudget ? 'Levi is paused until next month.' : 'The check-in and the daily report are paused until next month.' }}</template>
          </p>
          <div class="mt-1 h-3 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
            <div class="h-full" :class="share >= 0.8 ? 'bg-rose-500' : 'bg-indigo-500'" :style="{ width: `${Math.min(100, share * 100)}%` }" />
          </div>
        </div>
        <p class="text-xs text-slate-500">
          Costs are an estimate from the tokens Gemini reports. Only this app counts here: test runs and other apps on the same key do not. Google's own spending cap stays the hard stop.
        </p>
      </section>

      <section class="card space-y-3">
        <h2 class="font-bold">Cost per day, last 30 days</h2>
        <ol class="flex h-32 items-end gap-0.5">
          <li v-for="d in report.byDay" :key="d.day" class="flex h-full flex-1 items-end" :title="`${d.day}: ${usd(d.cost)}, ${d.requests} requests`">
            <span class="sr-only">{{ d.day }}: {{ usd(d.cost) }}, {{ d.requests }} requests</span>
            <div class="w-full rounded-t bg-indigo-500" :style="{ height: `${(d.cost / highest) * 100}%`, minHeight: d.requests ? '2px' : '0' }" aria-hidden="true" />
          </li>
        </ol>
        <p class="flex justify-between text-xs text-slate-500"><span>{{ report.byDay[0]?.day }}</span><span>highest day {{ usd(Math.max(...report.byDay.map((d) => d.cost))) }}</span><span>today</span></p>
      </section>

      <section class="card overflow-x-auto">
        <h2 class="mb-2 font-bold">This month</h2>
        <p v-if="!report.month.actions" class="text-slate-500">Nothing used yet.</p>
        <table v-else class="w-full text-left text-sm">
          <thead><tr class="text-slate-500"><th class="py-1">What</th><th>Times</th><th>Requests</th><th>Tokens</th><th>Cost</th><th>Per time</th></tr></thead>
          <tbody>
            <tr v-for="f in report.byFeature" :key="f.name" class="border-t border-slate-100">
              <td class="py-1">{{ FEATURES[f.name] ?? f.name }}</td><td>{{ num(f.actions) }}</td><td>{{ num(f.requests) }}</td><td>{{ num(f.tokens) }}</td><td>{{ usd(f.cost) }}</td><td>{{ usd(f.cost / f.actions) }}</td>
            </tr>
          </tbody>
          <thead v-if="report.byStudent.length"><tr class="text-slate-500"><th class="pt-4 pb-1">Who</th><th>Times</th><th>Requests</th><th>Tokens</th><th>Cost</th><th>Today</th></tr></thead>
          <tbody>
            <tr v-for="s in report.byStudent" :key="s.name" class="border-t border-slate-100">
              <td class="py-1">{{ s.name }}</td><td>{{ num(s.actions) }}</td><td>{{ num(s.requests) }}</td><td>{{ num(s.tokens) }}</td><td>{{ usd(s.cost) }}</td><td>{{ s.today }} of {{ data.limits.perDay }}</td>
            </tr>
          </tbody>
        </table>
      </section>

    </template>

    <form v-if="data" class="card space-y-3" @submit.prevent="save">
      <h2 class="font-bold">Limits</h2>
      <label class="block text-sm font-semibold">Budget per month, in dollars
        <input v-model.number="form.monthlyBudget" class="input mt-1 !w-40 block" type="number" min="0" max="1000" step="0.5" required />
      </label>
      <p class="text-sm text-slate-600">Over budget, the daily check-in and the daily Levi report stop by themselves until next month.</p>
      <label class="flex items-center gap-2 text-sm font-semibold">
        <input v-model="form.pauseAtBudget" type="checkbox" /> Then also pause Levi and the note buttons for the students
      </label>
      <label class="block text-sm font-semibold">Questions and note buttons per student per day
        <input v-model.number="form.perDay" class="input mt-1 !w-40 block" type="number" min="0" max="1000" step="1" required />
      </label>
      <div class="flex items-center gap-3">
        <button class="btn btn-primary" type="submit" :disabled="busy || !valid">Save</button>
        <span class="text-sm text-slate-500" role="status">{{ notice }}</span>
      </div>
    </form>
  </div>
</template>
