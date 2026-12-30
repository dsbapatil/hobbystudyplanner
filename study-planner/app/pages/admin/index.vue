<script setup lang="ts">
import type { AdminPrompt } from '~/composables/useAdminApi'

const { getPrompt, savePrompt, resetPrompt, errorText, formatTime } = useAdminApi()

const data = ref<AdminPrompt | null>(null)
const text = ref('')
const view = ref<'edit' | 'full'>('edit')
const busy = ref(false)
const error = ref('')
const notice = ref('')

const saved = computed(() => data.value?.custom?.text ?? data.value?.defaultText ?? '')
const dirty = computed(() => data.value !== null && text.value !== saved.value)
const length = computed(() => text.value.trim().length)
/** Same rules as promptTextSchema on the server. */
const problem = computed(() => {
  const bad = Object.keys(data.value?.blocks ?? {}).filter((name) => text.value.split(name).length !== 2)
  if (bad.length) return `Keep ${bad.join(' and ')} in the text exactly once.`
  if (length.value < 200) return 'The prompt is too short (at least 200 characters).'
  if (length.value > 60_000) return 'The prompt is too long (at most 60,000 characters).'
  return ''
})
/** What Levi really gets, with the blocks filled in. */
const fullText = computed(() =>
  data.value ? `${Object.entries(data.value.blocks).reduce((t, [name, block]) => t.replaceAll(name, () => block), text.value.replaceAll('{{ONTOLOGY}}', ''))}\n\n${data.value.memoryNote}` : ''
)

async function run(work: () => Promise<void>, done = '') {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await work()
    notice.value = done
  } catch (e) {
    reportClientError('caught', e)
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

const load = () =>
  run(async () => {
    data.value = await getPrompt()
    text.value = saved.value
  })

function apply(custom: AdminPrompt['custom']) {
  data.value = { ...data.value!, custom }
  text.value = saved.value
}

const save = () => run(async () => apply((await savePrompt(text.value)).custom), 'Saved. Levi uses this from the next message.')

function reset() {
  if (!window.confirm('Delete your version and go back to the default prompt? This cannot be undone.')) return
  void run(async () => apply((await resetPrompt()).custom), 'Levi uses the default prompt again.')
}

onBeforeRouteLeave(() => !dirty.value || window.confirm('Your changes are not saved. Leave anyway?'))
function onUnload(e: BeforeUnloadEvent) {
  if (dirty.value) e.preventDefault()
}
onMounted(() => {
  window.addEventListener('beforeunload', onUnload)
  void load()
})
onBeforeUnmount(() => window.removeEventListener('beforeunload', onUnload))
</script>

<template>
  <section class="card space-y-4">
    <div class="flex flex-wrap items-center gap-2">
      <h1 class="text-xl font-bold">Levi system prompt</h1>
      <span v-if="data" class="rounded-full px-3 py-1 text-xs font-bold" :class="data.custom ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'">
        {{ data.custom ? `Your version, saved ${formatTime(data.custom.updatedAt)}` : `Default ${data.version}` }}
      </span>
      <div v-if="data" class="ml-auto flex gap-1">
        <button class="btn" :class="view === 'edit' ? 'btn-primary' : 'btn-soft'" type="button" :aria-pressed="view === 'edit'" @click="view = 'edit'">Edit</button>
        <button class="btn" :class="view === 'full' ? 'btn-primary' : 'btn-soft'" type="button" :aria-pressed="view === 'full'" @click="view = 'full'">Full text</button>
      </div>
    </div>

    <p v-if="data?.custom && data.custom.basedOn !== data.version" class="rounded-2xl bg-amber-50 p-3 text-sm text-amber-900">
      The default prompt changed ({{ data.custom.basedOn }} → {{ data.version }}) after you saved yours. Levi still uses your version, without those changes.
    </p>
    <p v-if="error" class="text-sm font-medium text-rose-600" role="alert">{{ error }}</p>
    <button v-if="!data && error" class="btn btn-primary" type="button" @click="load">Try again</button>
    <p v-else-if="!data" class="text-slate-500">Loading…</p>

    <template v-else-if="view === 'edit'">
      <p class="text-sm text-slate-600">
        Saving changes Levi for every student. The app fills in <code v-pre>{{SKILLS}}</code> (skill list); see "Full text". Planning, notes and coaching instructions are in the skills, not here.
      </p>
      <textarea v-model="text" class="input !min-h-[60vh] font-mono !text-sm leading-relaxed" aria-label="Levi system prompt" spellcheck="false" :disabled="busy" />
      <p v-if="problem" class="text-sm font-medium text-rose-600" role="alert">{{ problem }}</p>
      <div class="flex flex-wrap items-center gap-2">
        <button class="btn btn-primary" type="button" :disabled="busy || !dirty || Boolean(problem)" @click="save">Save</button>
        <button class="btn btn-soft" type="button" :disabled="busy || !dirty" @click="text = saved">Undo changes</button>
        <button v-if="data.custom" class="btn btn-danger" type="button" :disabled="busy" @click="reset">Reset to default</button>
        <span class="text-sm text-slate-500" role="status">{{ notice || `${length.toLocaleString('en-GB')} characters` }}</span>
      </div>
    </template>
    <template v-else>
      <p class="text-sm text-slate-600">What Levi gets{{ dirty ? ' if you save your changes' : '' }}. The student's agenda is added per message.</p>
      <pre class="max-h-[70vh] overflow-auto rounded-2xl bg-slate-50 p-4 text-sm whitespace-pre-wrap break-words ring-1 ring-slate-200">{{ fullText }}</pre>
    </template>
  </section>
</template>
