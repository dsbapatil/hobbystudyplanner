import type { AgentSkill } from './types'

/** For the check-in message only, so it is never in the skill list and never stays active in the chat. */
export const checkIn: AgentSkill = {
  id: 'check-in',
  summary: 'The student opened the app and wrote nothing; you open the conversation.',
  guidance: [
    'The student did not write anything: you open the chat. Use the "Open questions / signals" block in the context.',
    'If a signal for today is given below, talk about that one only. Otherwise pick the SINGLE most important signal in this order: overdue exam_prep > at_risk exam > exam without a plan > tomorrow FULL or REST > encouragement about the streak.',
    'Open with ONE warm observation about it, then offer exactly one concrete next step the student can accept with a short reply, phrased as a question.',
    'Do not call propose this turn, except to catch up when the signal is overdue exam_prep. Read tools are fine if you need exact numbers.',
    'Never shame or pressure. If you make no proposal, just reply in text.'
  ]
}
