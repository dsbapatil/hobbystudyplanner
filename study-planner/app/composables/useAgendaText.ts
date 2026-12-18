import type { IsoDate, ProposedChange } from '#shared/types/planner'
import { daysBetween } from '#shared/utils/dates'
import type { AgendaOption } from '#shared/utils/engine'
import type { PreviewMark } from '#shared/utils/proposal-preview'
import { isVocabSession } from '#shared/utils/workload'
import type { OpenProposal } from './useApi'

/** The text of a proposal card. Also what Levi gets back as "the card on screen", so keep it to what is shown. */
export function useAgendaText() {
  const { t } = useI18n()
  const { snapshot, today } = usePlanner()
  const { tt, formatDate } = useUiText()

  function lineText(change: ProposedChange): string {
    if (change.op === 'update_item' && change.patch.status === 'spillover' && Object.keys(change.patch).length === 1) {
      const topic = snapshot.value?.items.find((i) => i.id === change.itemId)?.topicOrSection
      if (topic) return t('ui.assistant.plan.later', { topic })
    }
    return change.summary.replace(/\d{4}-\d{2}-\d{2}/g, (d) => formatDate(d))
  }
  const warningTexts = (o: AgendaOption) => [...new Set(o.warnings.map((w) => tt(w.text)))]

  /** The card as Levi gets it ("Card on the student's screen"): the same lines the student reads. */
  function describeOptions(options: AgendaOption[]): OpenProposal {
    return { options: options.map((o) => ({ id: o.id, recommended: o.recommended, lines: o.changes.map(lineText), warnings: warningTexts(o) })) }
  }

  /** The lines worth reading: a cancelled vocab session is a few minutes of a study session, not a decision. */
  function shownChanges(o: AgendaOption): ProposedChange[] {
    const items = snapshot.value?.items ?? []
    return o.changes.filter((c) => {
      if (c.op !== 'delete_item') return true
      const item = items.find((i) => i.id === c.itemId)
      return !item || !isVocabSession(item)
    })
  }

  /** "Today" / "Tomorrow" / "in 4 days" from today. */
  function distance(date: IsoDate): string {
    const n = today.value ? daysBetween(today.value, date) : 0
    if (n === 0) return t('ui.today')
    if (n === 1) return t('ui.tomorrow')
    if (n < 0) return ''
    return t('ui.preview.inDays', { count: n })
  }

  /** What happens to a task on a day of the preview ("New", "From Mon 14 Dec", …). */
  function markLabel(mark: PreviewMark, other?: IsoDate): string {
    if (mark === 'new') return t('ui.preview.new')
    if (mark === 'in') return other ? t('ui.preview.from', { date: formatDate(other) }) : t('ui.preview.new')
    if (mark === 'out') return t('ui.preview.to', { date: other ? formatDate(other) : '' })
    if (mark === 'later') return t('ui.preview.later')
    if (mark === 'removed') return t('ui.preview.removed')
    return ''
  }

  return { lineText, warningTexts, shownChanges, distance, markLabel, describeOptions }
}
