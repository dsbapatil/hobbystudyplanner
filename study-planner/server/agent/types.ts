import { z } from 'zod'
import type {
  AgentUiAction,
  TaskKind,
  MemoryCategory,
  ProposedChange,
  IsoDate,
  ScheduleSnapshot,
  StudentMemory,
  StudentProfile
} from '../../shared/types/planner'
import type { ProposeParams } from '../../shared/utils/engine'
import type { NoteDraft } from '../../shared/utils/notes'
import type { OpenTarget } from '../../shared/utils/open-target'
import type { UiContext } from '../../shared/utils/ui-context'

export type { ProposeParams }

/** The options card currently on the student's screen, as the client describes it in the copilot request. */
export interface OpenProposal {
  options: Array<{ id: 'a' | 'b' | 'c'; recommended: boolean; lines: string[]; warnings: string[] }>
}

/** The student said yes to an option on the open card. The client performs POST /api/agenda/schedule. */
export interface ApplyOption {
  id: 'a' | 'b' | 'c'
}

// ---------- Final reply contract ----------

export const INTENTS = ['add_item', 'update_subjects', 'edit_plan', 'chat_only'] as const
export type AgentIntent = (typeof INTENTS)[number]

/** A single new item proposed by propose (a lone add_item op). */
export interface ProposedItem {
  date: IsoDate
  subject: string
  kind: TaskKind
  topicOrSection: string
  examId: number | null
  language?: string | null
  notes?: string
  estMinutes?: number
}

const uiActionSchema = z
  .object({
    view: z.literal('calendar'),
    focusDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
  })
  .strict()

/** The validated reply handed to the HTTP route (it wraps this as an `agent_intent` SurfaceEvent). */
export const agentReplySchema = z.object({
  replyText: z.string().min(1),
  intent: z.enum(INTENTS),
  uiAction: uiActionSchema.optional()
})

export interface AgentReply {
  replyText: string
  intent: AgentIntent
  uiAction?: AgentUiAction
}

// ---------- Long-term memory operations ----------

export type MemoryOp =
  | { kind: 'save'; category: MemoryCategory; content: string; replacesId?: number }
  | { kind: 'forget'; id: number }

export interface ReportedIssue {
  category: string
  severity: number
  summary: string
}

// ---------- Proposals carried by the loop ----------

export interface Proposal {
  intent: Exclude<AgentIntent, 'chat_only'>
  proposedItem?: ProposedItem
  proposedSubjects?: string[]
  proposedChanges?: ProposedChange[]
  /** Limits for this request only, sent with proposedChanges to POST /api/agenda/propose. */
  proposeParams?: ProposeParams
}

// ---------- Tools ----------

export interface ToolContext {
  snapshot: ScheduleSnapshot
  profile: StudentProfile
  /** Long-term memories owned by the agent module. */
  memories?: StudentMemory[]
  /** The student's message plus the last lines of the chat. Absent outside a real turn. */
  studentSaid?: string
  /** The options card on screen, if any. */
  openProposal?: OpenProposal
  /** A new proposal was already made this turn, so the card on screen is about to be replaced. */
  newProposal?: boolean
}

export interface ToolOutcome {
  /** Compact JSON sent back to the model. */
  result: Record<string, unknown>
  proposal?: Proposal
  /** Set by save_memory / forget_memory. */
  memoryOp?: MemoryOp
  /** Set by report_issue (telemetry only, never a planner write). */
  issue?: ReportedIssue
  /** Set by schedule: the client applies this option. */
  applyOption?: ApplyOption
  /** Set by show_screen: the place in the app the client opens. */
  screen?: OpenTarget
  /** Set by draft_note: the client puts it, unsaved, in the open note. */
  noteDraft?: NoteDraft
  /** The tool crashed (a bug, not a refusal). For the developer log. */
  crash?: unknown
}

/** A failure the chat survives, for the developer log. `code` says what failed. */
export interface SilentFailure {
  code: string
  message: string
  detail?: Record<string, unknown>
}

/** Coarse progress signal for the UI. Never carries model text, tool args or user data. */
export type AgentProgress = import('../harness').AgentEvent

export interface AgentRunInput {
  message: string
  history?: Array<{ role: 'user' | 'assistant'; text: string }>
  snapshot: ScheduleSnapshot
  profile: StudentProfile
  /** Optional preloaded memories; when omitted and a session profileId is given, Levi loads them itself. */
  memories?: StudentMemory[]
  client?: import('../harness').LlmClient
  /** The options card on the student's screen, if any. */
  openProposal?: OpenProposal
  /** What the student has on screen, and typed but did not save. */
  uiContext?: UiContext
  /** Optional progress callback (SSE). Errors thrown by it are swallowed. */
  onProgress?: (e: AgentProgress) => void
}

export interface ToolCallLog {
  name: string
  args: unknown
  ok: boolean
}

export interface AgentResult {
  reply: AgentReply
  /** Present when intent is add_item. */
  proposedItem?: ProposedItem
  /** Present when intent is update_subjects. */
  proposedSubjects?: string[]
  /** Present when intent is edit_plan. */
  proposedChanges?: ProposedChange[]
  /** Present with proposedChanges when the student gave limits for this request only. */
  proposeParams?: ProposeParams
  /** Present when the student said yes to an option on the open card. */
  applyOption?: ApplyOption
  /** Present when Levi opened a place in the app with show_screen. */
  screen?: OpenTarget
  /** Present when Levi drafted text for a note with draft_note. Not saved. */
  noteDraft?: NoteDraft
  /** Long-term memory updates emitted during this turn (persisted by the HTTP route). */
  memoryOps?: MemoryOp[]
  /** First report_issue of the turn (later ones are ignored). */
  reportedIssue?: ReportedIssue
  /** Skill ids injected for this turn. */
  skillsUsed?: string[]
  /** True when Gemini could not be reached; the reply is a friendly fallback. */
  aiUnavailable: boolean
  steps: number
  toolCalls: ToolCallLog[]
  warnings: string[]
  promptVersion: string
  /** finishReason of the final model turn (diagnostics only). */
  finishReason?: string
}
