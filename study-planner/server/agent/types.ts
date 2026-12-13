import { z } from 'zod'
import type {
  AgentUiAction,
  ItemCategory,
  IsoDate,
  ReshuffleOption,
  ScheduleSnapshot,
  StudentProfile,
  SurfaceMode,
  SurfacePayload
} from '../../shared/types/planner'

// ---------- Final reply contract ----------

export const INTENTS = ['plan_exam', 'reshuffle', 'add_item', 'lighten_today', 'chat_only'] as const
export type AgentIntent = (typeof INTENTS)[number]

/** Modes the agent may request (mirrors AGENT_MODES in shared/utils/surface.ts). */
export const AGENT_SURFACE_MODES = ['normal_day', 'behind_schedule', 'exam_planning'] as const satisfies readonly SurfaceMode[]

/** What the model is asked to output (and the JSON schema we give Gemini for the forced final answer). */
export const modelReplyStrictSchema = z.object({
  replyText: z.string().min(1),
  intent: z.enum(INTENTS),
  targetMode: z.enum(AGENT_SURFACE_MODES).optional()
})

/** Lenient parse of the model output: unknown intent -> chat_only, unknown mode dropped (spec §6.4). */
export const modelReplySchema = z.object({
  replyText: z.string().trim().min(1).max(2000),
  intent: z.enum(INTENTS).catch('chat_only'),
  targetMode: z.enum(AGENT_SURFACE_MODES).optional().catch(undefined)
})

/** A single new item proposed by propose_item (SurfacePayload has no slot for it yet; see report). */
export interface ProposedItem {
  date: IsoDate
  subject: string
  category: ItemCategory
  topicOrSection: string
  examId: number | null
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

// ---------- Proposals carried by the loop ----------

export interface Proposal {
  intent: Exclude<AgentIntent, 'chat_only'>
  targetMode?: SurfaceMode
  payload?: SurfacePayload
  proposedItem?: ProposedItem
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
  /** Set by show_widget for view navigation, focusing a date, or opening a notebook. */
  uiAction?: AgentUiAction
}

export type ReshuffleOptionForTools = ReshuffleOption

export interface AgentRunInput {
  message: string
  history?: Array<{ role: 'user' | 'assistant'; text: string }>
  snapshot: ScheduleSnapshot
  profile: StudentProfile
  client?: import('./client').AgentModelClient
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
  /** True when Gemini could not be reached; the reply is a friendly fallback. */
  aiUnavailable: boolean
  steps: number
  toolCalls: ToolCallLog[]
  warnings: string[]
  promptVersion: string
}
