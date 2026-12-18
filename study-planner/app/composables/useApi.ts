import type {
  AgentUiAction,
  ApiResponse,
  Exam,
  ItemCategory,
  ItemMove,
  ItemStatus,
  IsoDate,
  ProposedChange,
  ScheduleSnapshot,
  StudentProfile,
  StudyItem,
  SurfaceMode,
  SurfacePayload,
  SurfaceState,
  SyllabusDraft
} from '#shared/types/planner'
import type { ProposeParams, ProposeResult } from '#shared/utils/engine'
import { localIsoDate } from '#shared/utils/dates'

/** Any failed API call. `code` is the stable error code from the server (homework_fixed, bad_pin, ...). */
export class ApiError extends Error {
  constructor(
    public code: string,
    public status = 0
  ) {
    super(code)
    this.name = 'ApiError'
  }
}

/** A login profile as listed on the picker. */
export interface ProfileSummary {
  id: number
  name: string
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
  notes?: string
  estMinutes?: number
}

export interface CopilotReply {
  replyText: string
  sessionId?: string
  targetMode?: SurfaceMode
  payload?: SurfacePayload
  proposedItem?: ProposedItem
  proposedSubjects?: string[]
  proposedChanges?: ProposedChange[]
  /** Limits for this request only ("not Saturday"), passed on to /api/agenda/propose. */
  proposeParams?: ProposeParams
  /** The student told Levi to go ahead with an option of the card on screen. */
  applyOption?: { id: string; override: boolean }
  uiAction?: AgentUiAction
  remembered?: string[]
  defaultSlotsUpdated?: boolean
}

/** The proposal card on screen, as the student reads it. Sent with every chat message so Levi can apply it on request. */
export interface OpenProposal {
  options: { id: string; recommended: boolean; lines: string[]; warnings: string[]; needsOverride: boolean }[]
}

export interface ChatSummary {
  id: string
  title: string
  updatedAt: string
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'

/** Typed wrapper around the { ok, data | error } envelope. Returns data or throws ApiError. */
export function useApi() {
  const router = useRouter()
  const resetPlannerState = usePlannerReset()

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

  async function onPinRequired(e: unknown) {
    if (e instanceof ApiError && e.code === 'pin_required') {
      // Logged out (or session expired): drop all in-memory data so it can never show for the next profile.
      resetPlannerState()
      if (router.currentRoute.value.path !== '/pin') await router.push('/pin')
    }
  }

  async function call<T>(method: Method, url: string, body?: Record<string, unknown>, query?: Record<string, unknown>): Promise<T> {
    try {
      return await send<T>(method, url, body, query)
    } catch (e) {
      await onPinRequired(e)
      throw e
    }
  }

  /** Reads an SSE body; returns the `result` envelope, or null if the stream ended without one. */
  async function readSse(res: Response, onProgress: (key: string) => void): Promise<ApiResponse<CopilotReply> | null> {
    if (!res.body) return null
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let result: ApiResponse<CopilotReply> | null = null
    const handle = (block: string) => {
      let name = 'message'
      const data: string[] = []
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith(':')) continue // heartbeat / comment
        if (line.startsWith('event:')) name = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
      if (!data.length) return
      try {
        const parsed = JSON.parse(data.join('\n'))
        if (name === 'progress' && typeof parsed?.key === 'string') onProgress(parsed.key)
        else if (name === 'result' && parsed && typeof parsed === 'object' && 'ok' in parsed) result = parsed
      } catch {
        /* ignore malformed event */
      }
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (value) buf += decoder.decode(value, { stream: !done })
      let i: number
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        handle(buf.slice(0, i))
        buf = buf.slice(i).replace(/^\r?\n\r?\n/, '')
      }
      if (done || result) break
    }
    void reader.cancel().catch(() => {})
    return result
  }

  /**
   * Chat call that streams progress keys (translation keys chosen by the server) while Levi works.
   * Falls back to the plain JSON call once if streaming is unavailable or breaks before a result.
   */
  async function copilotStream(
    message: string,
    history: { role: 'user' | 'assistant'; text: string }[],
    onProgress: (key: string) => void,
    sessionId?: string | null,
    openProposal?: OpenProposal | null
  ): Promise<CopilotReply> {
    const body = { today: localIsoDate(), message, history: history.slice(-6), ...(sessionId ? { sessionId } : {}), ...(openProposal ? { openProposal } : {}) }
    const plain = () => call<CopilotReply>('POST', '/api/ai/copilot', body)
    let envelope: ApiResponse<CopilotReply> | null = null
    let status = 0
    try {
      const res = await fetch('/api/ai/copilot', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        credentials: 'same-origin',
        body: JSON.stringify(body)
      })
      status = res.status
      const type = res.headers.get('content-type') ?? ''
      if (type.includes('text/event-stream')) envelope = await readSse(res, onProgress)
      else if (type.includes('application/json')) {
        // Early failures (logged out, bad input) answer as plain JSON envelopes.
        const json = await res.json().catch(() => null)
        if (json && typeof json === 'object' && 'ok' in json) envelope = json as ApiResponse<CopilotReply>
      }
    } catch {
      envelope = null
    }
    if (!envelope) return plain()
    if (envelope.ok) return envelope.data
    const e = new ApiError(envelope.error, status || 200)
    await onPinRequired(e)
    throw e
  }

  /** Mutating routes always get the browser's local date as `today`. */
  const mutate = <T>(method: Method, url: string, body: Record<string, unknown> = {}) =>
    call<T>(method, url, { today: localIsoDate(), ...body })

  return {
    init: () => call<InitData>('GET', '/api/surface/init', undefined, { today: localIsoDate() }),

    listProfiles: () => call<{ profiles: ProfileSummary[] }>('GET', '/api/auth/profiles'),
    createLoginProfile: (name: string, pin: string) => call<ProfileSummary>('POST', '/api/auth/profiles', { name, pin }),
    login: (profileId: number, pin: string) => call<ProfileSummary>('POST', '/api/auth/pin', { profileId, pin }),
    logout: () => call<unknown>('POST', '/api/auth/logout', {}),
    me: () => call<ProfileSummary>('GET', '/api/auth/me'),
    changePin: (currentPin: string, newPin: string) => call<unknown>('POST', '/api/profile/pin', { currentPin, newPin }),
    getProfile: () => call<{ profile: StudentProfile | null }>('GET', '/api/profile'),
    putProfile: (profile: StudentProfile) => call<{ profile: StudentProfile }>('PUT', '/api/profile', { ...profile }),
    deleteMemory: (id: number) => call<{ deletedId: number }>('DELETE', `/api/memories/${id}`),

    /** Only ticking, parking and notes. Every other task change goes through agendaPropose + agendaSchedule. */
    patchItem: (id: number, b: { status?: ItemStatus; notes?: string }) =>
      mutate<{ item: StudyItem; dayCompleted: boolean }>('PATCH', `/api/items/${id}`, b),

    confirmExam: (b: { subject: string; title: string; examDate: IsoDate; color?: string; override?: boolean; moves?: { itemId: number; toDate: IsoDate }[]; items: { topicOrSection: string; scheduledDate: IsoDate | null; estMinutes?: number }[] }) =>
      mutate<{ exam: Exam; createdItems: StudyItem[]; droppedTopics: string[] }>('POST', '/api/exams/confirm', b),
    planExam: (title: string, examDate: IsoDate, today: IsoDate, topics: { name: string; estMinutes?: number }[]) =>
      call<{ draft: SyllabusDraft; summary: string | null; source: 'ai' | 'mixed' | 'fallback' }>('POST', '/api/exams/plan', { title, subject: title, examDate, today, topics }),
    deleteExam: (id: number) => call<{ deletedId: number; deletedItemCount: number }>('DELETE', `/api/exams/${id}`),

    renameSubject: (from: string, to: string) =>
      call<{ subjects: string[]; examCount: number; itemCount: number }>('POST', '/api/subjects/rename', { from, to }),

    agendaPropose: (changes: ProposedChange[], params?: ProposeParams) =>
      mutate<ProposeResult & { fingerprint: string }>('POST', '/api/agenda/propose', { changes, ...(params ? { params } : {}) }),
    agendaSchedule: (b: { changes: ProposedChange[]; fingerprint: string; override?: boolean; overrideIndexes?: number[] }) =>
      mutate<{ applied: number }>('POST', '/api/agenda/schedule', b),

    applyReshuffle: (moves: ItemMove[], override = false) => mutate<{ updatedCount: number }>('POST', '/api/reshuffle/apply', { moves, ...(override ? { override: true } : {}) }),

    /** The route may not exist yet (404). Callers handle ApiError with status 404. */
    copilot: (message: string, history: { role: 'user' | 'assistant'; text: string }[]) =>
      mutate<CopilotReply>('POST', '/api/ai/copilot', { message, history: history.slice(-6) }),
    copilotStream,
    listChats: () => call<{ sessions: ChatSummary[] }>('GET', '/api/ai/sessions'),
    getChat: (id: string) => call<{ messages: { role: 'user' | 'assistant'; text: string }[] }>('GET', `/api/ai/sessions/${id}`),
    deleteChat: (id: string) => call<unknown>('DELETE', `/api/ai/sessions/${id}`),
    /** Fire-and-forget: tells the developer log that the student dismissed a Levi proposal. */
    proposalRejected: (intent: 'add_item' | 'update_subjects' | 'edit_plan' | 'plan_exam') => {
      void call<unknown>('POST', '/api/ai/feedback', { kind: 'proposal_rejected', intent }).catch(() => {})
    },
    copilotCheckin: () => mutate<CopilotReply>('POST', '/api/ai/copilot', { checkin: true }),

    noteHelper: (b: { mode: 'formula' | 'diagram' | 'summary'; prompt: string; subject?: string; topic?: string; locale?: 'en' | 'nl' }) =>
      call<{ label: string; latex?: string; mermaid?: string; html?: string }>('POST', '/api/ai/note-helper', b)
  }
}
