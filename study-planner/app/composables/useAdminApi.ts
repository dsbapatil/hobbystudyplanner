import type { ApiResponse } from '#shared/types/planner'
import type { ReviewReport } from '~~/server/agent/review'
import type { AiLimits, UsageReport } from '~~/server/agent/usage'
import { ApiError } from '~/composables/useApi'

export interface AdminPage<T> {
  rows: T[]
  pageSize: number
  hasMore: boolean
}

export interface AdminPrompt {
  custom: { text: string; basedOn: string; updatedAt: string } | null
  defaultText: string
  version: string
  blocks: Record<string, string>
  memoryNote: string
}

export interface AdminSessionRow {
  id: string
  student: string
  title: string | null
  turns: number
  created_at: string
  updated_at: string
}

export interface AdminSessionDetail {
  session: { id: string; student: string; state: unknown; created_at: string; updated_at: string }
  turns: { turn_index: number; user_text: string; reply: string; contents: unknown; tool_results: Record<string, string>; created_at: string }[]
  logs: { id: string; turn_index: number; step: number; kind: string; data: unknown; created_at: string }[]
}

export interface AdminReview {
  reports: ReviewReport[]
  reviewedTo: string | null
  lastError: string | null
  busy: boolean
}

export interface AdminUsage {
  /** Null while the database has no ai_usage table. */
  report: UsageReport | null
  limits: AiLimits
}

const ERRORS: Record<string, string> = {
  bad_pin: 'That PIN is not right.',
  pin_locked: 'Too many wrong tries. Try again in 5 minutes.',
  admin_not_configured: 'ADMIN_PIN is not set on the server. Add it to .env and restart.',
  admin_required: 'Please log in again.',
  validation: 'The server did not accept this input.',
  not_found: 'Not found. It may have been deleted.',
  review_busy: 'A review is already running. Look again in a minute.',
  ai_unavailable: 'The AI did not answer. It may be over its spending limit. Try again later.',
  over_budget: 'This month is over the AI budget. Raise it on the AI usage page first.',
  network: 'No connection to the server.'
}

/** Admin calls. Separate from useApi: the admin is not a student, so the student login is never touched. */
export function useAdminApi() {
  /** null = not checked yet */
  const loggedIn = useState<boolean | null>('admin.loggedIn', () => null)

  async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: Record<string, unknown>, query?: Record<string, unknown>): Promise<T> {
    try {
      const res = await $fetch<ApiResponse<T>>(`/api/admin/${path}`, { method, body, query })
      if (!res.ok) throw new ApiError(res.error)
      return res.data
    } catch (e) {
      if (e instanceof ApiError) throw e
      const err = e as { statusCode?: number; data?: { error?: unknown } }
      const code = typeof err.data?.error === 'string' ? err.data.error : err.statusCode ? 'server_error' : 'network'
      if (typeof err.data?.error !== 'string') reportClientError(err.statusCode ? 'bad_reply' : 'network', `${method} /api/admin/${path}: ${err.statusCode ?? code}`)
      throw new ApiError(code, err.statusCode)
    }
  }

  return {
    loggedIn,
    errorText: (e: unknown) => ERRORS[e instanceof ApiError ? e.code : ''] ?? 'Something went wrong on the server.',
    formatTime: (iso: string) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }),
    me: () => call('GET', 'me'),
    login: (pin: string) => call('POST', 'login', { pin }),
    logout: () => call('POST', 'logout', {}),
    getPrompt: () => call<AdminPrompt>('GET', 'prompt'),
    savePrompt: (text: string) => call<Pick<AdminPrompt, 'custom'>>('PUT', 'prompt', { text }),
    resetPrompt: () => call<Pick<AdminPrompt, 'custom'>>('DELETE', 'prompt'),
    listSessions: (offset: number) => call<AdminPage<AdminSessionRow>>('GET', 'sessions', undefined, { offset }),
    getSession: (id: string) => call<AdminSessionDetail>('GET', `sessions/${encodeURIComponent(id)}`),
    getReview: () => call<AdminReview>('GET', 'review'),
    runReview: () => call<{ outcome: 'done' | 'nothing_new' }>('POST', 'review', {}),
    getUsage: () => call<AdminUsage>('GET', 'usage'),
    saveLimits: (limits: AiLimits) => call<{ limits: AiLimits }>('PUT', 'usage', { ...limits }),
    readTable: (name: string, offset: number) => call<AdminPage<Record<string, unknown>>>('GET', `tables/${name}`, undefined, { offset })
  }
}
