/**
 * Another agent as a tool: for a job that needs its own instructions, tools or many steps. It runs in a throwaway
 * session; only its answer comes back, as an ordinary tool result. It sees what the calling agent knows, as data.
 */
import { z } from 'zod'
import { createAgent, type AgentOptions } from './agent.ts'
import { SUB_AGENT } from './prompts.ts'
import { memoryStore } from './store.ts'
import { defineTool, type ToolContext } from './tools.ts'

export interface AgentToolOptions extends Omit<AgentOptions, 'store'> {
  name: string
  /** When to use it and what it returns. */
  description: string
  /** Give the sub-agent the caller's context, plan, saved facts and results so far. Default: true. */
  shareContext?: boolean
  /** May run at the same time as other parallel tools. Only for sub-agents that change nothing the others use. */
  parallel?: boolean
}

const MAX_RESULT_CHARS = 1_500

function callerContext({ message, context, state, toolCalls }: ToolContext): string {
  return [
    `The user's request to the calling agent: ${message}`,
    context,
    state.summary && `Earlier in that conversation: ${state.summary}`,
    state.plan.length > 0 && `The calling agent's plan:\n${state.plan.map((s) => `- [${s.status}] ${s.title}`).join('\n')}`,
    Object.keys(state.memory).length > 0 && `Saved facts:\n${Object.entries(state.memory).map(([k, v]) => `- ${k}: ${v}`).join('\n')}`,
    toolCalls.length > 0 && `Results so far:\n${toolCalls.map((c) => `- ${c.name}(${JSON.stringify(c.args ?? {}).slice(0, 600)}): ${JSON.stringify(c.response).slice(0, MAX_RESULT_CHARS)}`).join('\n')}`
  ].filter(Boolean).join('\n\n')
}

export function agentTool({ name, description, shareContext = true, parallel, instructions, workspace = false, ...options }: AgentToolOptions) {
  return defineTool({
    name,
    description,
    ...(parallel ? { parallel } : {}),
    schema: z.object({ task: z.string().min(1).describe('The complete task, with every name, date, number and limit it needs.') }),
    run: async ({ task }, caller) => {
      const agent = createAgent({ ...options, workspace, instructions: `${instructions}\n\n${SUB_AGENT}`, store: memoryStore() })
      const r = await agent.send({ message: task, profileId: caller.profileId, ...(caller.signal ? { signal: caller.signal } : {}), ...(shareContext ? { context: callerContext(caller) } : {}) })
      caller.addUsage(r.usage)
      if (r.status !== 'ok') throw new Error(`The sub-agent gave no answer (${r.status}).`)
      return { answer: r.text }
    }
  })
}
