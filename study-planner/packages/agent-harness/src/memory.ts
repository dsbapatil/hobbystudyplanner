import { z } from 'zod'
import { emptyCompression, type CompressionState } from './compression-state.ts'
import { defineTool } from './tools.ts'

export const PLAN_STATUSES = ['planned', 'in_progress', 'done', 'cancelled'] as const

export interface PlanStep {
  title: string
  status: (typeof PLAN_STATUSES)[number]
}

/** What the agent carries from turn to turn within one session. Plain JSON, so any store can keep it. */
export interface SessionState {
  memory: Record<string, string>
  plan: PlanStep[]
  activeSkills: string[]
  /** Summary of the turns before `summarizedThrough`. */
  summary: string
  summarizedThrough: number
  compression: CompressionState
}

export const emptyState = (): SessionState => ({
  memory: {}, plan: [], activeSkills: [], summary: '', summarizedThrough: 0, compression: emptyCompression()
})

/** Fills in what a stored state misses. Older versions kept the plan as text and had no compression state. */
export function normalizeState(raw: unknown): SessionState {
  const saved = (raw ?? {}) as Partial<Omit<SessionState, 'plan'>> & { plan?: PlanStep[] | string }
  const plan: PlanStep[] = typeof saved.plan === 'string' ? (saved.plan.trim() ? [{ title: saved.plan.trim(), status: 'planned' }] : []) : saved.plan ?? []
  const state = { ...emptyState(), ...saved, plan, compression: { ...emptyCompression(), ...saved.compression } }
  state.compression.compressedThrough = Math.max(state.compression.compressedThrough, state.summarizedThrough)
  return state
}

export const openSteps = (state: SessionState) => state.plan.filter((s) => s.status === 'planned' || s.status === 'in_progress')

export const UPDATE_STATE = 'update_state'

export function updateStateTool(state: SessionState) {
  return defineTool({
    name: UPDATE_STATE,
    description:
      'Save facts you will need later in this conversation, and/or set your action plan for multi-step work. Skip it for simple questions.',
    schema: z.object({
      memory: z
        .array(z.object({ key: z.string().min(1), value: z.string().describe('Empty string deletes the key') }))
        .optional(),
      plan: z
        .array(z.object({ title: z.string().min(1), status: z.enum(PLAN_STATUSES).default('planned') }))
        .optional()
        .describe('The full plan, finished steps included: it replaces the current one. Empty list clears it. Leave out if unchanged.')
    }),
    run: ({ memory, plan }) => {
      for (const { key, value } of memory ?? []) {
        if (value) state.memory[key] = value
        else delete state.memory[key]
      }
      if (plan !== undefined) state.plan = plan
      return { saved: true, memoryKeys: Object.keys(state.memory), plan: state.plan }
    }
  })
}
