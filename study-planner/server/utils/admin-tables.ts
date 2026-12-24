/** The tables the admin can read row by row (chats, usage and settings have their own pages), with the newest-first order of each. Nothing outside this list is readable. */
export const ADMIN_TABLES = {
  app_errors: 'id DESC',
  agent_issues: 'id DESC'
} as const

export type AdminTable = keyof typeof ADMIN_TABLES

export const isAdminTable = (name: string): name is AdminTable => Object.hasOwn(ADMIN_TABLES, name)
