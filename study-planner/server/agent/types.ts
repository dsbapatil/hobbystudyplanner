import { z } from 'zod'
import type {
  AgentUiAction,
  DefaultSlots,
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

// ---------- Final reply contract ----------

export const INTENTS = ['plan_exam', 'reshuffle', 'add_item', 'lighten_today', 'update_subjects', 'edit_plan', 'chat_only'] as const
export type AgentIntent = (typeof INTENTS)[number]

/** Modes the agent may request (mirrors AGENT_MODES in shared/utils/surface.ts). */
export const AGENT_SURFACE_MODES = ['normal_day', 'behind_schedule', 'exam_planning'] as const satisfies readonly SurfaceMode[]

/** A single new item proposed by propose_item. */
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
    view: z.enum(['calendar', 'exams', 'notes']).optional(),
    focusDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    subject: z.string().min(1).max(60).optional(),
    examId: z.number().int().optional(),
    openTaskId: z.number().int().optional(),
    openExamWizard: z.boolean().optional()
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
  | { kind: 'save'; category: MemoryCategory; content: string; replacesId?: number; defaultSlots?: DefaultSlots }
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
}

// ---------- Tools ----------

export interface ToolContext {
  snapshot: ScheduleSnapshot
  profile: StudentProfile
}

export interface ToolOutcome {
  /** Compact JSON sent back to the model. */
  result: Record<string, unknown>
  proposal?: Proposal
  /** Set by show_widget. */
  widgetMode?: SurfaceMode
  /** Set by show_widget for view navigation, focusing a date, scoping a subject/exam, or opening a notebook. */
  uiAction?: AgentUiAction
  /** Set by save_memory / forget_memory. */
  memoryOp?: MemoryOp
  /** Set by report_issue (telemetry only, never a planner write). */
  issue?: ReportedIssue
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
}
