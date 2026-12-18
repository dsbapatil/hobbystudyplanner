import { z } from 'zod'
import type {
  AgentUiAction,
  ItemCategory,
  MemoryCategory,
  ProposedChange,
  IsoDate,
  ReshuffleOption,
  ScheduleSnapshot,
  StudentProfile,
  SurfaceMode,
  SurfacePayload
} from '../../shared/types/planner'
import type { ProposeParams } from '../../shared/utils/engine'

export type { ProposeParams }

/** The options card currently on the student's screen, as the client describes it in the copilot request. */
export interface OpenProposal {
  options: Array<{ id: 'a' | 'b' | 'c'; recommended: boolean; lines: string[]; warnings: string[]; needsOverride: boolean }>
}

/** The student said yes to an option on the open card. The client performs POST /api/agenda/schedule. */
export interface ApplyOption {
  id: 'a' | 'b' | 'c'
  override: boolean
}

// ---------- Final reply contract ----------

export const INTENTS = ['plan_exam', 'reshuffle', 'add_item', 'lighten_today', 'update_subjects', 'edit_plan', 'chat_only'] as const
export type AgentIntent = (typeof INTENTS)[number]

/** Modes the agent may request (mirrors AGENT_MODES in shared/utils/surface.ts). */
export const AGENT_SURFACE_MODES = ['normal_day', 'behind_schedule', 'exam_planning'] as const satisfies readonly SurfaceMode[]

/** A single new item proposed by propose_changes (a lone add_item op). */
export interface ProposedItem {
  date: IsoDate
  subject: string
  category: ItemCategory
  topicOrSection: string
  examId: number | null
  notes?: string
  estMinutes?: number
}

const payloadSchema = z
  .object({
    reshuffleOptions: z.array(z.any()).optional(),
    targetItemIds: z.array(z.number()).optional(),
    syllabusDraft: z.any().optional()
  })
  .strict()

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
  targetMode: z.enum(AGENT_SURFACE_MODES).optional(),
  payload: payloadSchema.optional(),
  uiAction: uiActionSchema.optional()
})

export interface AgentReply {
  replyText: string
  intent: AgentIntent
  targetMode?: SurfaceMode
  payload?: SurfacePayload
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
  targetMode?: SurfaceMode
  payload?: SurfacePayload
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
}

export type ReshuffleOptionForTools = ReshuffleOption

/** Coarse progress signal for the UI. Never carries model text, tool args or user data. */
export type AgentProgress =
  | { kind: 'thinking' }
  | { kind: 'tool'; tool: string }
  | { kind: 'skill'; id: string }
  | { kind: 'retry' }
  | { kind: 'finalizing' }

export interface AgentRunInput {
  message: string
  history?: Array<{ role: 'user' | 'assistant'; text: string }>
  snapshot: ScheduleSnapshot
  profile: StudentProfile
  client?: import('./client').AgentModelClient
  /** The options card on the student's screen, if any. */
  openProposal?: OpenProposal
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
