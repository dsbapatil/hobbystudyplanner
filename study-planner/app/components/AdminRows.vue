<script setup lang="ts">
import type { AdminPage } from '~/composables/useAdminApi'

/** The rows of one table from ADMIN_TABLES (server/utils/admin-tables.ts), newest first. */
const props = defineProps<{ table: 'app_errors' | 'agent_issues'; empty: string }>()

const { readTable, errorText, formatTime } = useAdminApi()

const page = ref<AdminPage<Record<string, unknown>> | null>(null)
const offset = ref(0)
const busy = ref(false)
const error = ref('')

async function load(to = 0) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    page.value = await readTable(props.table, to)
    offset.value = to
  } catch (e) {
    reportClientError('caught', e)
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

const isLong = (v: unknown) => (typeof v === 'object' && v !== null) || (typeof v === 'string' && v.length > 200)
function show(column: string, v: unknown) {
  if (v === null || v === '') return '–'
  return column.endsWith('_at') ? formatTime(String(v)) : String(v)
}

onMounted(() => load())
</script>

<template>
  <div class="space-y-4" :aria-busy="busy">
    <div v-if="error" class="space-y-2" role="alert">
      <p class="text-sm font-medium text-rose-600">{{ error }}</p>
      <button class="btn btn-primary" type="button" @click="load(offset)">Try again</button>
    </div>
    <p v-else-if="!page" class="text-slate-500">Loading…</p>
    <template v-if="page">
      <p v-if="!page.rows.length" class="text-slate-500">{{ empty }}</p>
      <ul v-else class="space-y-3">
        <li v-for="(row, i) in page.rows" :key="`${offset}-${i}`" class="rounded-2xl p-3 ring-1 ring-slate-200">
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
      <AdminPager :offset="offset" :count="page.rows.length" :page-size="page.pageSize" :has-more="page.hasMore" :disabled="busy" @go="load" />
    </template>
  </div>
</template>
