/** Sentinel user message that triggers Levi's proactive check-in (matched by the `proactive-checkin` skill). */
export const CHECKIN_SENTINEL = '[CHECKIN]'

/**
 * Resolves what the agent loop receives for a copilot request.
 * A check-in always sends the sentinel with an empty history; the sentinel is never a student message.
 */
export function resolveCopilotInput(b: {
  message?: string
  history?: { role: 'user' | 'assistant'; text: string }[]
  checkin?: boolean
}): { message: string; history: { role: 'user' | 'assistant'; text: string }[] } {
  if (b.checkin) return { message: CHECKIN_SENTINEL, history: [] }
  return { message: b.message ?? '', history: b.history ?? [] }
}
