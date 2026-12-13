import type {
  AgentUiAction,
  ApiResponse,
  DayType,
  Exam,
  ItemCategory,
  ItemMove,
  ItemStatus,
  IsoDate,
  ScheduleSnapshot,
  StudentProfile,
  StudyItem,
  SurfaceMode,
  SurfacePayload,
  SurfaceState
} from '#shared/types/planner'
import { localIsoDate } from '#shared/utils/dates'

/** Any failed API call. `code` is the stable error code from the server (day_full, bad_pin, ...). */
export class ApiError extends Error {
  constructor(
    public code: string,
    public status = 0
  ) {
    super(code)
    this.name = 'ApiError'
  }
}

export interface InitData {
  snapshot: ScheduleSnapshot
  surface: SurfaceState
  streak: number
  profile: StudentProfile | null
}

export interface ProposedItem {
  date: IsoDate
  subject: string
  category: ItemCategory
  topicOrSection: string
  examId: number | null
}

export interface CopilotReply {
  replyText: string
  targetMode?: SurfaceMode
  payload?: SurfacePayload
  proposedItem?: ProposedItem
  uiAction?: AgentUiAction
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'

/** Typed wrapper around the { ok, data | error } envelope. Returns data or throws ApiError. */
export function useApi() {
  const router = useRouter()

  async function send<T>(method: Method, url: string, body?: Record<string, unknown>, query?: Record<string, unknown>): Promise<T> {
    try {
      const res = await $fetch<ApiResponse<T>>(url, { method, body, query })
      if (res && typeof res === 'object' && 'ok' in res) {
        if (res.ok) return res.data
        throw new ApiError(res.error, 200)
      }
      throw new ApiError('server_error', 200)
    } catch (e) {
      if (e instanceof ApiError) throw e
      const err = e as { status?: number; statusCode?: number; data?: { error?: unknown } }
      const status = err.status ?? err.statusCode ?? 0
      const code = typeof err.data?.error === 'string' ? err.data.error : status ? `http_${status}` : 'network'
      throw new ApiError(code, status)
    }
  }

  async function call<T>(method: Method, url: string, body?: Record<string, unknown>, query?: Record<string, unknown>): Promise<T> {
    try {
      return await send<T>(method, url, body, query)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'pin_required') await router.push('/pin')
      throw e
    }
  }

  /** Mutating routes always get the browser's local date as `today`. */
  const mutate = <T>(method: Method, url: string, body: Record<string, unknown> = {}) =>
    call<T>(method, url, { today: localIsoDate(), ...body })

  return {
    init: () => call<InitData>('GET', '/api/surface/init', undefined, { today: localIsoDate() }),

    login: (pin: string) => call<{ authenticated: boolean }>('POST', '/api/auth/pin', { pin }),
    getProfile: () => call<{ profile: StudentProfile | null }>('GET', '/api/profile'),
    putProfile: (profile: StudentProfile) => call<{ profile: StudentProfile }>('PUT', '/api/profile', { ...profile }),

    createItem: (b: { scheduledDate: IsoDate; subject: string; category: ItemCategory; topicOrSection: string; examId?: number | null; notes?: string }) =>
      mutate<{ item: StudyItem }>('POST', '/api/items', b),
    patchItem: (id: number, b: { status?: ItemStatus; scheduledDate?: IsoDate; notes?: string; overrideCap?: boolean }) =>
      mutate<{ item: StudyItem; dayCompleted: boolean }>('PATCH', `/api/items/${id}`, b),
    deleteItem: (id: number) => call<{ deletedId: number }>('DELETE', `/api/items/${id}`),

    setDayType: (startDate: IsoDate, endDate: IsoDate, dayType: DayType) =>
      call<{ updatedDates: IsoDate[]; parkedItemIds: number[] }>('POST', '/api/days/type', { startDate, endDate, dayType }),

    confirmExam: (b: { subject: string; title: string; examDate: IsoDate; items: { topicOrSection: string; scheduledDate: IsoDate | null }[] }) =>
      mutate<{ exam: Exam; createdItems: StudyItem[]; droppedTopics: string[] }>('POST', '/api/exams/confirm', b),
    patchExam: (id: number, b: { title?: string; subject?: string; examDate?: IsoDate }) =>
      mutate<{ exam: Exam; overdueItemIds: number[] }>('PATCH', `/api/exams/${id}`, b),
    deleteExam: (id: number) => call<{ deletedId: number; deletedItemCount: number }>('DELETE', `/api/exams/${id}`),

    applyReshuffle: (moves: ItemMove[]) => mutate<{ updatedCount: number }>('POST', '/api/reshuffle/apply', { moves }),

    /** The route may not exist yet (404). Callers handle ApiError with status 404. */
    copilot: (message: string, history: { role: 'user' | 'assistant'; text: string }[]) =>
      mutate<CopilotReply>('POST', '/api/ai/copilot', { message, history: history.slice(-6) }),

    noteHelper: (b: { mode: 'formula' | 'diagram' | 'summary'; prompt: string; subject?: string; topic?: string; locale?: 'en' | 'nl' }) =>
      call<{ label: string; latex?: string; mermaid?: string; html?: string }>('POST', '/api/ai/note-helper', b)
  }
}
