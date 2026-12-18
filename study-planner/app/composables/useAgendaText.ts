import type { ProposedChange } from '#shared/types/planner'
import type { AgendaOption } from '#shared/utils/engine'

/** The text of a proposal card. Also what Levi gets back as "the card on screen", so keep it to what is shown. */
export function useAgendaText() {
  const { t } = useI18n()
  const { snapshot } = usePlanner()
  const { tt, formatDate } = useUiText()

  function lineText(change: ProposedChange): string {
    if (change.op === 'update_item' && change.patch.status === 'spillover' && Object.keys(change.patch).length === 1) {
      const topic = snapshot.value?.items.find((i) => i.id === change.itemId)?.topicOrSection
      if (topic) return t('ui.assistant.plan.later', { topic })
    }
    return change.summary.replace(/\d{4}-\d{2}-\d{2}/g, (d) => formatDate(d))
  }
  const warningTexts = (o: AgendaOption) => [...new Set(o.warnings.map((w) => tt(w.text)))]

  return { lineText, warningTexts }
}
