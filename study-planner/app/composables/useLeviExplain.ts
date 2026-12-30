import type { AgendaOption } from '#shared/utils/engine'

/**
 * Levi explains the options card that the engine put on screen, through the normal chat agent (same session and
 * history), so the student can carry on in the chat. Only text comes back: proposals or "yes" in the reply are ignored.
 */
/** "Option 1: … Option 2: …" → one text per option. Anything that does not split cleanly gives []. */
function splitByOption(reply: string, count: number): string[] {
  const parts = reply.split(/(?:^|\n)\s*[*_#\s]*(?:option|optie)\s*(\d+)\s*[*_]*\s*[:.\-–—)]?[*_]*\s*/i)
  const out: string[] = []
  for (let i = 1; i < parts.length; i += 2) out[Number(parts[i]) - 1] = (parts[i + 1] ?? '').replace(/[*_]{2,}/g, '').trim()
  return Array.from({ length: count }, (_, i) => out[i] ?? '').every(Boolean) ? out.slice(0, count) : []
}

export function useLeviExplain() {
  const { t } = useI18n()
  const api = useApi()
  const { agentEnabled, chatLog, chatSessionId, setChatSession, chatEpoch } = usePlanner()
  const { describeOptions } = useAgendaText()

  const text = ref('')
  /** Levi's words per option (index = card order); empty when the reply cannot be split. */
  const perOption = ref<string[]>([])
  const loading = ref(false)
  let seq = 0

  async function explain(options: AgendaOption[]) {
    const mine = ++seq
    text.value = ''
    perOption.value = []
    if (!agentEnabled.value || !options.length) {
      loading.value = false
      return
    }
    loading.value = true
    const epoch = chatEpoch.value
    const message = t('ui.assistant.plan.explainAsk')
    const history = [...chatLog.value]
    try {
      const reply = await api.copilotStream(message, history, () => {}, chatSessionId.value, describeOptions(options))
      if (mine !== seq || epoch !== chatEpoch.value) return
      if (reply.sessionId) setChatSession(reply.sessionId)
      chatLog.value.push({ role: 'user', text: message }, { role: 'assistant', text: reply.replyText })
      text.value = reply.replyText
      perOption.value = splitByOption(reply.replyText, options.length)
    } catch (e) {
      reportClientError('caught', e)
      // The card works without the explanation.
    } finally {
      if (mine === seq) loading.value = false
    }
  }

  function cancel() {
    seq++
    perOption.value = []
    loading.value = false
  }

  return { text, perOption, loading, explain, cancel }
}
