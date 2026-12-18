import { z } from 'zod'
import { defineTool } from './tools'

/** What the agent carries from turn to turn within one session. */
export interface SessionState {
  memory: Record<string, string>
  plan: string
  activeSkills: string[]
  /** Summary of the turns before `summarizedThrough`. */
  summary: string
  summarizedThrough: number
}

export const emptyState = (): SessionState => ({ memory: {}, plan: '', activeSkills: [], summary: '', summarizedThrough: 0 })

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
      plan: z.string().optional().describe('Replaces the current plan. Empty string clears it.')
    }),
    run: ({ memory, plan }) => {
      for (const { key, value } of memory ?? []) {
        if (value) state.memory[key] = value
        else delete state.memory[key]
      }
      if (plan !== undefined) state.plan = plan
      return { memory: state.memory, plan: state.plan }
    }
  })
}
