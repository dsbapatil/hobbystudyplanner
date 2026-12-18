import type { AgendaOption } from '#shared/utils/engine'

/**
 * Levi explains the options card that the engine put on screen, through the normal chat agent (same session and
 * history), so the student can carry on in the chat. Only text comes back: proposals or "yes" in the reply are ignored.
 */
export function useLeviExplain() {
  const { t } = useI18n()
  const api = useApi()
  const { agentEnabled, chatLog, chatSessionId, setChatSession, chatEpoch } = usePlanner()
  const { describeOptions } = useAgendaText()

  const text = ref('')
  const loading = ref(false)
  let seq = 0

  async function explain(options: AgendaOption[]) {
    const mine = ++seq
    text.value = ''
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
    } catch {
      // The card works without the explanation.
    } finally {
      if (mine === seq) loading.value = false
    }
  }

  function cancel() {
    seq++
    loading.value = false
  }

  return { text, loading, explain, cancel }
}
