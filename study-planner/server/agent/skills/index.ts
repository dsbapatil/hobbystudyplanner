import type { UiContext } from '../../../shared/utils/ui-context'
import { agenda } from './agenda'
import { appHelp } from './app-help'
import { checkIn } from './check-in'
import { coaching } from './coaching'
import { notes } from './notes'
import { revisionSummary } from './revision-summary'
import type { AgentSkill } from './types'

export type { AgentSkill } from './types'

/** Sentinel message the client sends for the proactive check-in (the student wrote nothing). */
export const CHECKIN_SENTINEL = '[CHECKIN]'
export const isCheckinMessage = (message: string): boolean => /\[CHECKIN\]/.test(message)

/** The skills Levi can load. What is needed in every chat belongs in the system prompt instead. */
export const AGENT_SKILLS: readonly AgentSkill[] = [agenda, notes, revisionSummary, appHelp, coaching]

export const SKILL_IDS = AGENT_SKILLS.map((s) => s.id) as [string, ...string[]]

/** Tools Levi only has while their skill is active. */
export const SKILL_TOOL_NAMES: ReadonlySet<string> = new Set(AGENT_SKILLS.flatMap((s) => s.toolNames ?? []))

export function getSkill(id: string): AgentSkill | undefined {
  return AGENT_SKILLS.find((s) => s.id === id)
}

/** Static "# Skills" section of the system prompt: id + one-line summary per skill. */
export function skillsPromptText(): string {
  return [
    '# Skills',
    'A skill holds the instructions for one kind of request, sometimes with extra tools. Load it with load_skill(id):',
    ...AGENT_SKILLS.map((s) => `- ${s.id}: ${s.summary}`),
    'When a request matches a skill that is not active yet, load it before anything else, and always before saying that you cannot do something. Active skills stay with you for the whole chat. No skill is needed for a greeting or small talk.'
  ].join('\n')
}

/** Skills the app switches on itself, from what is on screen: a small model sometimes forgets to load them. */
export function skillsForScreen(on: { checkin: boolean; openCard: boolean; ui?: UiContext }): string[] {
  const inNotes = on.ui?.page === 'notes' || on.ui?.focus?.widget === 'TaskBookCard' || on.ui?.form?.widget === 'TaskBookCard'
  const planning = on.checkin || on.openCard || (!inNotes && on.ui !== undefined && on.ui.page !== 'profile')
  const settings = !inNotes && on.ui?.page === 'profile'
  return [...(inNotes ? ['notes'] : []), ...(planning ? ['agenda'] : []), ...(settings ? ['app-help'] : [])]
}

/** Instructions for this one message. Only the check-in has them. */
export function messageInstructions(message: string, checkinAbout?: string): string | undefined {
  if (!isCheckinMessage(message)) return undefined
  return ['## Check-in', ...checkIn.guidance.map((g) => `- ${g}`), ...(checkinAbout ? [`- The signal for today, the only one to talk about: ${checkinAbout}`] : [])].join('\n')
}
