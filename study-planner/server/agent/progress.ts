import type { AgentProgress } from './types'

/** Fixed i18n keys the UI shows while Levi works. Never derived from model text, args or user data. */
export const PROGRESS_KEYS = {
  thinking: 'ui.assistant.progress.thinking',
  schedule: 'ui.assistant.progress.schedule',
  exams: 'ui.assistant.progress.exams',
  plan: 'ui.assistant.progress.plan',
  memory: 'ui.assistant.progress.memory',
  skill: 'ui.assistant.progress.skill',
  retry: 'ui.assistant.progress.retry',
  finalizing: 'ui.assistant.progress.finalizing',
  generic: 'ui.assistant.progress.generic'
} as const

const TOOL_KEYS: Record<string, string> = {
  get_schedule: PROGRESS_KEYS.schedule,
  get_subject_details: PROGRESS_KEYS.schedule,
  get_progress: PROGRESS_KEYS.schedule,
  get_item_notes: PROGRESS_KEYS.schedule,
  get_overdue: PROGRESS_KEYS.schedule,
  find_free_slots: PROGRESS_KEYS.schedule,
  get_exams: PROGRESS_KEYS.exams,
  get_exam_scope: PROGRESS_KEYS.exams,
  propose_exam_plan: PROGRESS_KEYS.plan,
  propose_reshuffle: PROGRESS_KEYS.plan,
  propose_item: PROGRESS_KEYS.plan,
  propose_lighten_day: PROGRESS_KEYS.plan,
  propose_update_subjects: PROGRESS_KEYS.plan,
  propose_changes: PROGRESS_KEYS.plan,
  save_memory: PROGRESS_KEYS.memory,
  forget_memory: PROGRESS_KEYS.memory,
  report_issue: PROGRESS_KEYS.thinking,
  load_skill: PROGRESS_KEYS.skill,
  show_widget: PROGRESS_KEYS.generic
}

export function progressKeyForTool(tool: string): string {
  return Object.prototype.hasOwnProperty.call(TOOL_KEYS, tool) ? TOOL_KEYS[tool]! : PROGRESS_KEYS.generic
}

/** Small, safe SSE payload for a progress event. */
export function progressPayload(e: AgentProgress): { kind: AgentProgress['kind']; key: string } {
  switch (e.kind) {
    case 'thinking': return { kind: e.kind, key: PROGRESS_KEYS.thinking }
    case 'tool': return { kind: e.kind, key: progressKeyForTool(e.tool) }
    case 'skill': return { kind: e.kind, key: PROGRESS_KEYS.skill }
    case 'retry': return { kind: e.kind, key: PROGRESS_KEYS.retry }
    case 'finalizing': return { kind: e.kind, key: PROGRESS_KEYS.finalizing }
  }
}
