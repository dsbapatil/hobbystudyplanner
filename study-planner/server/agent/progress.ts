import type { AgentProgress } from './types'

/** Fixed i18n keys the UI shows while Levi works. Never derived from model text, args or user data. */
export const PROGRESS_KEYS = {
  thinking: 'ui.assistant.progress.thinking',
  schedule: 'ui.assistant.progress.schedule',
  exams: 'ui.assistant.progress.exams',
  plan: 'ui.assistant.progress.plan',
  memory: 'ui.assistant.progress.memory',
  skill: 'ui.assistant.progress.skill',
  note: 'ui.assistant.progress.note',
  retry: 'ui.assistant.progress.retry',
  finalizing: 'ui.assistant.progress.finalizing',
  generic: 'ui.assistant.progress.generic'
} as const

const TOOL_KEYS: Record<string, string> = {
  get_agenda: PROGRESS_KEYS.schedule,
  get_progress: PROGRESS_KEYS.schedule,
  get_topic_notes: PROGRESS_KEYS.schedule,
  get_setup: PROGRESS_KEYS.schedule,
  get_exams: PROGRESS_KEYS.exams,
  propose: PROGRESS_KEYS.plan,
  schedule: PROGRESS_KEYS.plan,
  show_screen: PROGRESS_KEYS.thinking,
  draft_note: PROGRESS_KEYS.note,
  save_memory: PROGRESS_KEYS.memory,
  forget_memory: PROGRESS_KEYS.memory,
  report_issue: PROGRESS_KEYS.thinking,
  load_skill: PROGRESS_KEYS.skill
}

export function progressKeyForTool(tool: string): string {
  return Object.prototype.hasOwnProperty.call(TOOL_KEYS, tool) ? TOOL_KEYS[tool]! : PROGRESS_KEYS.generic
}

/** Small, safe SSE payload for a progress event. */
export function progressPayload(e: AgentProgress): { kind: AgentProgress['kind']; key: string } {
  switch (e.kind) {
    case 'compressing':
    case 'thinking': return { kind: e.kind, key: PROGRESS_KEYS.thinking }
    case 'tool': return { kind: e.kind, key: progressKeyForTool(e.tool) }
    case 'skill': return { kind: e.kind, key: PROGRESS_KEYS.skill }
    case 'retry': return { kind: e.kind, key: PROGRESS_KEYS.retry }
    case 'finalizing': return { kind: e.kind, key: PROGRESS_KEYS.finalizing }
  }
}
