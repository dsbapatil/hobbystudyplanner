<script setup lang="ts">
import type { AdminPage, AdminSessionDetail, AdminSessionRow } from '~/composables/useAdminApi'

const { listSessions, getSession, errorText, formatTime } = useAdminApi()

const page = ref<AdminPage<AdminSessionRow> | null>(null)
const offset = ref(0)
const detail = ref<AdminSessionDetail | null>(null)
const busy = ref(false)
const error = ref('')

async function run(work: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await work()
  } catch (e) {
    reportClientError('caught', e)
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

const go = (to: number) =>
  run(async () => {
    page.value = await listSessions(to)
    offset.value = to
  })
const open = (id: string) =>
  run(async () => {
    detail.value = await getSession(id)
    window.scrollTo({ top: 0 })
  })
const stepsOf = (turn: AdminSessionDetail['turns'][number]) => turnSteps(turn.contents, turn.reply)
const logsOf = (turn: number) => detail.value?.logs.filter((l) => l.turn_index === turn) ?? []

onMounted(() => go(0))
</script>

<template>
  <section class="card space-y-4" :aria-busy="busy">
    <p v-if="error" class="text-sm font-medium text-rose-600" role="alert">{{ error }}</p>
    <template v-if="detail">
      <button class="btn btn-soft" type="button" @click="detail = null">← All sessions</button>
      <h1 class="text-xl font-bold">{{ detail.session.student }}, {{ formatTime(detail.session.created_at) }}</h1>
      <p class="text-xs break-all text-slate-500">{{ detail.session.id }}</p>
      <AdminJson label="Session state" :value="detail.session.state" />
      <p v-if="!detail.turns.length" class="text-slate-500">No messages in this session.</p>
      <article v-for="turn in detail.turns" :key="turn.turn_index" class="space-y-2 border-t border-slate-200 pt-4">
        <p class="text-xs text-slate-500">Turn {{ turn.turn_index + 1 }}, {{ formatTime(turn.created_at) }}</p>
        <p class="rounded-2xl bg-indigo-50 p-3 text-sm whitespace-pre-wrap break-words"><strong>Student:</strong> {{ turn.user_text }}</p>
        <ol class="space-y-2 border-l-2 border-slate-200 pl-3" aria-label="What Levi did">
          <li v-for="(step, i) in stepsOf(turn)" :key="i">
            <p v-if="step.kind === 'thought'" class="text-sm whitespace-pre-wrap break-words text-slate-600"><strong>Thought:</strong> {{ step.text }}</p>
            <p v-else-if="step.kind === 'text'" class="text-sm whitespace-pre-wrap break-words"><strong>Wrote:</strong> {{ step.text }}</p>
            <AdminJson v-else :label="`Tool: ${step.name}${step.ok ? '' : ' (failed)'}`" :value="{ args: step.args, result: step.result }" />
          </li>
          <li v-if="!stepsOf(turn).some((s) => s.kind === 'thought')" class="text-xs text-slate-500">No thoughts saved for this turn.</li>
        </ol>
        <p class="rounded-2xl bg-slate-100 p-3 text-sm whitespace-pre-wrap break-words"><strong>Levi:</strong> {{ turn.reply }}</p>
        <AdminJson label="Model messages" :value="turn.contents" />
        <AdminJson v-if="Object.keys(turn.tool_results ?? {}).length" label="Large tool results" :value="turn.tool_results" />
        <AdminJson v-for="log in logsOf(turn.turn_index)" :key="log.id" :label="`Debug log, step ${log.step}: ${log.kind}`" :value="log.data" />
      </article>
    </template>

    <template v-else>
      <h1 class="text-xl font-bold">Sessions</h1>
      <button v-if="!page && error" class="btn btn-primary" type="button" @click="go(0)">Try again</button>
      <p v-else-if="!page" class="text-slate-500">Loading…</p>
      <template v-else>
        <p v-if="!page.rows.length" class="text-slate-500">No chats here.</p>
        <ul v-else class="divide-y divide-slate-200">
          <li v-for="s in page.rows" :key="s.id">
            <button class="w-full rounded-xl px-2 py-3 text-left hover:bg-slate-50" type="button" :disabled="busy" @click="open(s.id)">
              <span class="block truncate font-semibold">{{ s.title || '(no messages)' }}</span>
              <span class="text-sm text-slate-600">{{ s.student }}, {{ s.turns }} {{ s.turns === 1 ? 'turn' : 'turns' }}, {{ formatTime(s.updated_at) }}</span>
            </button>
          </li>
        </ul>
        <AdminPager :offset="offset" :count="page.rows.length" :page-size="page.pageSize" :has-more="page.hasMore" :disabled="busy" @go="go" />
      </template>
    </template>
  </section>
</template>
