/** The system tables the admin can read, with the newest-first order of each. Nothing outside this list is readable. */
export const ADMIN_TABLES = {
  app_errors: 'id DESC',
  agent_issues: 'id DESC',
  agent_debug_logs: 'id DESC',
  agent_sessions: 'updated_at DESC, id',
  agent_turns: 'created_at DESC, session_id, turn_index DESC',
  ai_usage: 'id DESC',
  app_config: 'key'
} as const

export type AdminTable = keyof typeof ADMIN_TABLES

export const isAdminTable = (name: string): name is AdminTable => Object.hasOwn(ADMIN_TABLES, name)
