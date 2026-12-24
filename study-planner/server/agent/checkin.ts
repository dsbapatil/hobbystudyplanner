import type { ScheduleSnapshot } from '../../shared/types/planner'
import { daysBetween } from '../../shared/utils/dates'
import { examInsights } from '../../shared/utils/insights'

/** Sentinel user message that triggers Levi's proactive check-in (see `messageInstructions` in skills/index.ts). */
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

export interface CheckinReason {
  /** Same signal = same key, so the student does not hear it every day. */
  key: string
  /** For Levi: the one thing to talk about. */
  about: string
}

/** An exam without a plan is worth a message from this many days before it. */
const NO_PLAN_DAYS = 28
/** The same signal again only after this many days. */
const REPEAT_DAYS = 3

/** Is there something to talk about today? Code decides, so a day on which all is well costs no AI call. */
export function checkinReason(snapshot: ScheduleSnapshot): CheckinReason | null {
  const exams = examInsights(snapshot) // nearest first
  const name = (x: (typeof exams)[number]) => `${x.subject} exam #${x.id} (${x.daysLeft} days left)`
  const behind = exams.find((x) => x.overdue > 0)
  if (behind) return { key: `overdue:${behind.id}`, about: `${behind.overdue} study task(s) for the ${name(behind)} were not done on their day. Offer to find new days for them.` }
  const risky = exams.find((x) => x.risk === 'at_risk' && !x.noPlan)
  if (risky) return { key: `at_risk:${risky.id}`, about: `there is not enough room left to study everything for the ${name(risky)}. Offer to look at it together.` }
  const unplanned = exams.find((x) => x.noPlan && x.daysLeft > 0 && x.daysLeft <= NO_PLAN_DAYS)
  if (unplanned) return { key: `no_plan:${unplanned.id}`, about: `the ${name(unplanned)} has no topics planned yet. Ask which topics it is about.` }
  return null
}

/** What app_config remembers per student (key checkin:<profile id>). */
export interface CheckinState {
  day?: string
  key?: string
  saidOn?: string
}

export function saidRecently(reason: CheckinReason, state: CheckinState, day: string): boolean {
  return state.key === reason.key && !!state.saidOn && daysBetween(state.saidOn, day) < REPEAT_DAYS
}
