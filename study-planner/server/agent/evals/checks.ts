import type { IsoDate, ScheduleSnapshot } from '../../../shared/types/planner'
import { checkPlacement, countsTowardCap, maxSlotsFor } from '../../../shared/utils/rules'
import { validateMoves } from '../../../shared/utils/reshuffle'
import { sanitizeDraft } from '../../../shared/utils/surface'
import type { AgentResult } from '../types'

/**
 * Independent rule checks on whatever the agent proposed. Uses the shared rules, never re-implements them.
 * Returns human-readable violations (empty = all good).
 */
export function checkProposalRules(snapshot: ScheduleSnapshot, result: Pick<AgentResult, 'reply' | 'proposedItem'>): string[] {
  const problems: string[] = []
  const { payload } = result.reply

  if (payload?.syllabusDraft) {
    const draft = payload.syllabusDraft
    if (draft.examDate <= snapshot.today) problems.push('exam date is not after today')
    const clean = sanitizeDraft(draft, snapshot)
    draft.items.forEach((it, i) => {
      if (it.scheduledDate && clean.items[i]?.scheduledDate !== it.scheduledDate) problems.push(`draft item "${it.topicOrSection}" on ${it.scheduledDate} breaks cap/deadline/day-type`)
    })
  }

  if (payload?.reshuffleOptions) {
    for (const opt of payload.reshuffleOptions) {
      const { invalid } = validateMoves(opt.moves, snapshot)
      for (const bad of invalid) problems.push(`option ${opt.id}: invalid move for item ${bad.move.itemId}`)
      for (const m of opt.moves) {
        const it = snapshot.items.find((i) => i.id === m.itemId)
        if (!it) problems.push(`option ${opt.id}: unknown item ${m.itemId}`)
        else if (it.category !== 'exam_prep') problems.push(`option ${opt.id}: moves a ${it.category} item (${it.id})`)
      }
      // Net load per day after applying the option must stay within the cap.
      const load = new Map<IsoDate, number>()
      for (const m of opt.moves) {
        const it = snapshot.items.find((i) => i.id === m.itemId)
        if (!it) continue
        const wasCounted = countsTowardCap(it)
        if (wasCounted) load.set(it.scheduledDate, (load.get(it.scheduledDate) ?? 0) - 1)
        if (m.newStatus !== 'spillover') load.set(m.newDate ?? it.scheduledDate, (load.get(m.newDate ?? it.scheduledDate) ?? 0) + 1)
      }
      for (const [date, delta] of load) {
        const total = snapshot.items.filter((i) => i.scheduledDate === date && countsTowardCap(i)).length + delta
        if (delta > 0 && total > maxSlotsFor(date, snapshot.overrides, snapshot.defaultSlots)) problems.push(`option ${opt.id}: ${date} would exceed the cap`)
      }
    }
  }

  const pi = result.proposedItem
  if (pi) {
    const check = checkPlacement({ category: pi.category, examId: pi.examId }, pi.date, snapshot)
    if (!check.ok) problems.push(`proposed item breaks rule: ${check.error}`)
  }
  return problems
}

const DUTCH_WORDS = /\b(het|de|een|je|jij|ik|niet|met|voor|van|dat|dit|ook|maar|kan|kun|wel|naar|op|is|zijn|heb|hebt|dag|vandaag|morgen|toets|planning)\b/gi
const ENGLISH_WORDS = /\b(the|you|your|is|are|to|for|and|that|this|with|can|not|it|of|on|have|today|tomorrow|test|plan)\b/gi

/** Crude language heuristic for evals: which language has more stopword hits. */
export function guessLanguage(text: string): 'en' | 'nl' | 'unknown' {
  const nl = (text.match(DUTCH_WORDS) ?? []).length
  const en = (text.match(ENGLISH_WORDS) ?? []).length
  if (nl === 0 && en === 0) return 'unknown'
  return nl > en ? 'nl' : 'en'
}
