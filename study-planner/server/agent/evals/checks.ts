import type { ScheduleSnapshot } from '../../../shared/types/planner'
import { checkPlacement } from '../../../shared/utils/rules'
import type { AgentResult } from '../types'

/**
 * Independent rule checks on whatever the agent proposed. Uses the shared rules, never re-implements them.
 * Returns human-readable violations (empty = all good).
 */
export function checkProposalRules(snapshot: ScheduleSnapshot, result: Pick<AgentResult, 'reply' | 'proposedItem'>): string[] {
  const problems: string[] = []
  const pi = result.proposedItem
  if (pi) {
    const check = checkPlacement({ kind: pi.kind, examId: pi.examId, language: pi.language, subject: pi.subject }, pi.date, snapshot)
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
