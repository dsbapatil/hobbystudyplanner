import { z } from 'zod'
import { isIsoDate } from '../../../shared/utils/dates'
import type { ToolContext, ToolOutcome } from '../types'

export interface AgentTool<S extends z.ZodType = z.ZodType> {
  name: string
  kind: 'read' | 'propose' | 'ui'
  description: string
  schema: S
  run: (args: z.infer<S>, ctx: ToolContext) => ToolOutcome
}

export function defineTool<S extends z.ZodType>(tool: AgentTool<S>): AgentTool<S> {
  return tool
}

/** YYYY-MM-DD that is a real calendar date. */
export const isoDateArg = z.string().refine(isIsoDate, { message: 'must be a real date formatted YYYY-MM-DD' })

/** Gemini-compatible JSON schema generated from the zod schema (so the two cannot drift). */
export function toParametersJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }) as Record<string, unknown>
  delete json.$schema
  delete json.additionalProperties
  return json
}

/** Short, model-readable summary of zod issues. */
export function formatZodIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ')
}

export const ok = (result: Record<string, unknown>) => ({ result: { ok: true, ...result } })
export const fail = (error: string, message: string, extra: Record<string, unknown> = {}) => ({
  result: { ok: false, error, message, ...extra }
})
