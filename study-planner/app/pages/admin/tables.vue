<script setup lang="ts">
import type { AdminPage } from '~/composables/useAdminApi'

// Same names as ADMIN_TABLES in server/utils/admin-tables.ts.
const TABLES = [
  { name: 'app_errors', label: 'Errors' },
  { name: 'agent_issues', label: 'Levi issues' },
  { name: 'agent_debug_logs', label: 'Levi debug logs' },
  { name: 'agent_sessions', label: 'Chat sessions' },
  { name: 'agent_turns', label: 'Chat turns' },
  { name: 'ai_usage', label: 'AI usage' },
  { name: 'app_config', label: 'App settings' }
] as const

const { readTable, errorText, formatTime } = useAdminApi()

const table = ref<string>(TABLES[0].name)
const page = ref<AdminPage<Record<string, unknown>> | null>(null)
const offset = ref(0)
const busy = ref(false)
const error = ref('')
let request = 0

async function load(name: string, to = 0) {
  // A slow answer for a table the admin already left is dropped.
  const mine = ++request
  if (name !== table.value) page.value = null
  table.value = name
  busy.value = true
  error.value = ''
  try {
    const result = await readTable(name, to)
    if (mine !== request) return
    page.value = result
    offset.value = to
  } catch (e) {
    if (mine === request) error.value = errorText(e)
  } finally {
    if (mine === request) busy.value = false
  }
}

const isLong = (v: unknown) => (typeof v === 'object' && v !== null) || (typeof v === 'string' && v.length > 200)
function show(column: string, v: unknown) {
  if (v === null || v === '') return '–'
  return column.endsWith('_at') ? formatTime(String(v)) : String(v)
}

onMounted(() => load(table.value))
</script>

<template>
  <section class="card space-y-4" :aria-busy="busy">
    <h1 class="text-xl font-bold">Logs &amp; tables</h1>
    <div class="flex flex-wrap gap-1">
      <button v-for="item in TABLES" :key="item.name" class="btn" :class="table === item.name ? 'btn-primary' : 'btn-soft'" type="button" :aria-pressed="table === item.name" @click="load(item.name)">
        {{ item.label }}
      </button>
    </div>
    <p v-if="table === 'agent_debug_logs'" class="text-sm text-slate-600">Only filled while debug logging is on: <code>npm run agent:debug -- on</code></p>
    <div v-if="error" class="space-y-2" role="alert">
      <p class="text-sm font-medium text-rose-600">{{ error }}</p>
      <button class="btn btn-primary" type="button" @click="load(table, offset)">Try again</button>
    </div>
    <p v-else-if="!page" class="text-slate-500">Loading…</p>
    <template v-if="page">
      <p v-if="!page.rows.length" class="text-slate-500">No rows here.</p>
      <ul v-else class="space-y-3">
        <li v-for="(row, i) in page.rows" :key="`${table}-${offset}-${i}`" class="rounded-2xl p-3 ring-1 ring-slate-200">
          <dl class="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
            <template v-for="(value, column) in row" :key="column">
              <dt class="font-semibold text-slate-500">{{ column }}</dt>
              <dd class="min-w-0 break-words">
                <AdminJson v-if="isLong(value)" label="Show" :value="value" />
                <template v-else>{{ show(String(column), value) }}</template>
              </dd>
            </template>
          </dl>
        </li>
      </ul>
      <AdminPager :offset="offset" :count="page.rows.length" :page-size="page.pageSize" :has-more="page.hasMore" :disabled="busy" @go="(to) => load(table, to)" />
    </template>
  </section>
</template>
