import type { FunctionDeclaration } from '@google/genai'
import { z } from 'zod'
import type { UsageTotals } from './llm.ts'
import type { SessionState } from './memory.ts'

/** Whose session it is: any stable id of a user, profile or tenant. */
export type OwnerId = string | number

/** What a tool can know about the message it runs for. */
export interface ToolContext {
  profileId: OwnerId
  sessionId: string
  /** What the user asked in this message. */
  message: string
  /** The `context` given to send(). */
  context?: string
  /** A copy: changes to it are not saved. */
  state: SessionState
  /** Tool calls that finished earlier in this message. */
  toolCalls: ReadonlyArray<{ name: string; args: unknown; ok: boolean; response: Record<string, unknown> }>
  /** Aborted when the message is cancelled. Pass it on to fetch and other slow work. */
  signal?: AbortSignal
  /** Adds tokens a tool spent on model calls to the totals of this message. */
  addUsage: (usage: UsageTotals) => void
}

export interface Tool<S extends z.ZodType = z.ZodType> {
  name: string
  description: string
  schema: S
  run: (args: z.infer<S>, context: ToolContext) => unknown
  /** A pure read: an identical call (same arguments) within one message returns the first successful result without running again. */
  cacheable?: boolean
  /** Does not depend on other calls in the same step and changes nothing they use, so it may run at the same time. */
  parallel?: boolean
}

// `any` so tools with different schemas fit in one array.
export type AnyTool = Tool<any>

export function defineTool<S extends z.ZodType>(tool: Tool<S>): Tool<S> {
  return tool
}

export function toDeclaration(tool: AnyTool): FunctionDeclaration {
  const schema = z.toJSONSchema(tool.schema, { target: 'draft-7', io: 'input' }) as Record<string, unknown>
  delete schema.$schema
  delete schema.additionalProperties
  return { name: tool.name, description: tool.description, parametersJsonSchema: schema }
}

/** Validates the arguments and runs the tool. Never throws: errors go back to the model so it can correct itself. */
export async function runTool(tools: AnyTool[], name: string, args: unknown, context: ToolContext): Promise<Record<string, unknown>> {
  const tool = tools.find((t) => t.name === name)
  if (!tool) return { error: `Unknown tool "${name}"` }
  const parsed = tool.schema.safeParse(args ?? {})
  if (!parsed.success) return { error: `Invalid arguments: ${z.prettifyError(parsed.error)}` }
  try {
    return { output: (await tool.run(parsed.data, context)) ?? null }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}
