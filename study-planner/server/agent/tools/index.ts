import type { z } from 'zod'
import type { ToolContext, ToolOutcome } from '../types'
import { type AgentTool, formatZodIssues, toParametersJsonSchema } from './define'
import { getAgenda, getExams, getProgress, getSetup, getTopicNotes } from './read'
import { proposeChanges } from './propose'
import { loadSkill } from './skills'
import { saveMemory, forgetMemory } from './memory'
import { reportIssue } from './report-issue'
import { schedule } from './schedule'
import { showScreen } from './screen'
import { draftNote } from './draft-note'

/** The tools defined in docs/design/06-agent-tools.md. */
export const TOOLS: AgentTool[] = [
  getAgenda, getExams, getProgress, getTopicNotes, getSetup, loadSkill,
  proposeChanges, schedule, showScreen, draftNote,
  saveMemory, forgetMemory, reportIssue
] as unknown as AgentTool[]

export const TOOL_REGISTRY: Record<string, AgentTool> = Object.fromEntries(TOOLS.map((t) => [t.name, t]))

export interface FunctionDeclarationLike {
  name: string
  description: string
  parametersJsonSchema: Record<string, unknown>
}

/** Gemini function declarations, generated from the same zod schemas used for validation. */
export function buildFunctionDeclarations(): FunctionDeclarationLike[] {
  return TOOLS.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: toParametersJsonSchema(t.schema) }))
}

/** Validates args and runs the tool. Never throws: problems come back as structured errors for the model. */
export function executeTool(name: string, rawArgs: unknown, ctx: ToolContext): ToolOutcome & { ok: boolean } {
  const tool = TOOL_REGISTRY[name]
  if (!tool) return { ok: false, result: { ok: false, error: 'unknown_tool', message: `No tool named ${name}`, available: TOOLS.map((t) => t.name) } }
  const parsed = (tool.schema as z.ZodType).safeParse(rawArgs ?? {})
  if (!parsed.success) return { ok: false, result: { ok: false, error: 'invalid_arguments', message: formatZodIssues(parsed.error) } }
  try {
    const outcome = tool.run(parsed.data, ctx)
    return { ...outcome, ok: outcome.result.ok !== false }
  } catch (err) {
    return { ok: false, crash: err, result: { ok: false, error: 'tool_failed', message: err instanceof Error ? err.message : 'Tool failed' } }
  }
}
