import type { FunctionDeclaration } from '@google/genai'
import { z } from 'zod'

export interface Tool<S extends z.ZodType = z.ZodType> {
  name: string
  description: string
  schema: S
  run: (args: z.infer<S>) => unknown
  /** A pure read: an identical call (same arguments) within one message returns the first successful result without running again. */
  cacheable?: boolean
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
export async function runTool(tools: AnyTool[], name: string, args: unknown): Promise<Record<string, unknown>> {
  const tool = tools.find((t) => t.name === name)
  if (!tool) return { error: `Unknown tool "${name}"` }
  const parsed = tool.schema.safeParse(args ?? {})
  if (!parsed.success) return { error: `Invalid arguments: ${z.prettifyError(parsed.error)}` }
  try {
    return { output: (await tool.run(parsed.data)) ?? null }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}
