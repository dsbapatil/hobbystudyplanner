<script setup lang="ts">
import { ApiError, type ProposedItem } from '~/composables/useApi'

const { t } = useI18n()
const route = useRoute()
const { surface, snapshot, assistantOpen, dispatch, applyAgentReply, addItem, init, notify } = usePlanner()
const { tt, formatDate } = useUiText()
const api = useApi()

const open = assistantOpen
const input = ref('')
const sending = ref(false)
const comingSoon = ref(false)
const log = useState<{ role: 'user' | 'assistant'; text: string }[]>('planner.chatLog', () => [])
const pendingItem = ref<ProposedItem | null>(null)
const confirmingItem = ref(false)
const logEl = ref<HTMLElement | null>(null)

const prompt = computed(() => tt(surface.value?.assistantPrompt) || t('ui.assistant.hello'))

function scrollLog() {
  nextTick(() => {
    if (logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight
  })
}

async function openExamWizard() {
  if (!snapshot.value || !surface.value) await init()
  dispatch({ source: 'human', type: 'add_exam_clicked' })
  if (route.path !== '/') await navigateTo('/')
}

async function send(message: string) {
  const text = message.trim()
  if (!text || sending.value) return
  sending.value = true
  comingSoon.value = false
  const history = [...log.value]
  log.value.push({ role: 'user', text })
  input.value = ''
  scrollLog()
  try {
    const reply = await api.copilot(text, history)
    log.value.push({ role: 'assistant', text: reply.replyText })
    pendingItem.value = reply.proposedItem ?? null
    scrollLog()
    // The agent only proposes; the app validates and decides what view/widget changes.
    await applyAgentReply(reply)
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.code === 'not_found')) comingSoon.value = true
    else if (!(e instanceof ApiError && e.code === 'pin_required')) notify(t('ui.assistant.failed'))
  } finally {
    sending.value = false
    scrollLog()
  }
}

async function confirmProposedItem() {
  const item = pendingItem.value
  if (!item || confirmingItem.value) return
  confirmingItem.value = true
  const ok = await addItem({
    scheduledDate: item.date,
    subject: item.subject,
    category: item.category,
    topicOrSection: item.topicOrSection,
    examId: item.examId
  })
  confirmingItem.value = false
  if (ok) {
    pendingItem.value = null
    notify(t('ui.assistant.itemAdded'))
  }
}
</script>

<template>
  <div class="fixed bottom-20 right-4 z-40 flex max-w-[calc(100vw-2rem)] flex-col items-end gap-2 sm:bottom-4">
    <Transition name="widget">
      <div v-if="open" class="card flex w-96 max-w-full flex-col gap-3 shadow-xl" style="position: relative">
        <div class="flex items-start justify-between gap-2">
          <p class="text-sm font-medium">{{ prompt }}</p>
          <button class="btn btn-soft !min-h-11 !min-w-11 !px-2" :aria-label="t('ui.assistant.collapse')" @click="open = false">▾</button>
        </div>

        <div class="flex flex-wrap gap-2">
          <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" :disabled="sending" @click="openExamWizard">
            {{ t('ui.assistant.planExam') }}
          </button>
          <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" :disabled="sending" @click="send(t('ui.assistant.catchUpMsg'))">
            {{ t('ui.assistant.catchUp') }}
          </button>
          <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" :disabled="sending" @click="send(t('ui.assistant.tiredMsg'))">
            {{ t('ui.assistant.tired') }}
          </button>
        </div>

        <ul v-if="log.length > 0 || sending" ref="logEl" class="max-h-72 space-y-1.5 overflow-y-auto pr-1 text-sm">
          <li
            v-for="(m, i) in log.slice(-12)"
            :key="i"
            class="rounded-xl px-3 py-2"
            :class="m.role === 'user' ? 'ml-6 bg-indigo-100 dark:bg-indigo-900/50' : 'mr-6 bg-slate-100 dark:bg-slate-700'"
          >
            {{ m.text }}
          </li>
          <li v-if="sending" class="mr-6 flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-500 dark:bg-slate-700 dark:text-slate-300">
            <span class="inline-block size-2 animate-bounce rounded-full bg-indigo-500" />
            <span>{{ t('ui.assistant.thinking') }}</span>
          </li>
        </ul>

        <div v-if="pendingItem" class="space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50 p-3 text-xs dark:border-indigo-700 dark:bg-indigo-950/50">
          <p class="font-bold">{{ t(`ui.category.${pendingItem.category}`) }} · {{ pendingItem.subject }}</p>
          <p>{{ pendingItem.topicOrSection }} ({{ formatDate(pendingItem.date) }})</p>
          <div class="flex gap-2">
            <button class="btn btn-primary !min-h-11 flex-1 text-xs" type="button" :disabled="confirmingItem" @click="confirmProposedItem">
              {{ t('ui.add.submit') }}
            </button>
            <button class="btn btn-soft !min-h-11 !px-3 text-xs" type="button" @click="pendingItem = null">{{ t('ui.dismiss') }}</button>
          </div>
        </div>

        <p v-if="comingSoon" class="rounded-xl bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">{{ t('ui.assistant.soon') }}</p>

        <form class="flex gap-2" @submit.prevent="send(input)">
          <input v-model="input" class="input" :placeholder="t('ui.assistant.placeholder')" :disabled="sending" />
          <button class="btn btn-primary !min-w-11" type="submit" :disabled="sending || !input.trim()">{{ sending ? '…' : '➤' }}</button>
        </form>
      </div>
    </Transition>
    <button
      v-if="!open"
      class="flex size-14 items-center justify-center rounded-full bg-indigo-600 text-2xl text-white shadow-lg transition hover:scale-105"
      :aria-label="t('ui.assistant.open')"
      @click="open = true"
    >
      💬
    </button>
  </div>
</template>
