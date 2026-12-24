import type { AgentSkill } from './types'

export const coaching: AgentSkill = {
  id: 'coaching',
  summary: 'How am I doing: progress, streak, being ready for a test, and tips on how to study.',
  guidance: [
    'Call get_progress (it includes numbers per subject), so your encouragement is about something real.',
    'Mention a risk only when "Exam readiness" in the context shows it.',
    'Keep study tips practical and brief: active recall, spaced repetition, 40 minutes of focus with short breaks, one subject at a time.',
    'End with ONE concrete next step or ONE question.'
  ]
}
