import type { Content, Part } from '@google/genai'
import type { Locale } from '../../shared/types/planner'
import { AGENT_MODEL, MAX_CALLS_PER_STEP, MAX_HISTORY_MESSAGES, MAX_MESSAGE_CHARS, MAX_STEPS } from './config'
import { createGeminiClient, type AgentModelClient } from './client'
import { buildContextText } from './context'
import { buildSystemPrompt, PROMPT_VERSION } from './prompts/system'
import { buildFunctionDeclarations, executeTool } from './tools'
import {
  agentReplySchema,
  modelReplySchema,
  modelReplyStrictSchema,
  type AgentReply,
  type AgentResult,
  type AgentRunInput,
  type Proposal,
  type ToolCallLog
} from './types'
import { z } from 'zod'

const FALLBACK_TEXT: Record<Locale, { unavailable: string; confused: string }> = {
  en: {
    unavailable: "I can't reach my brain right now, sorry! Your planner still works as usual. Try asking me again in a bit.",
    confused: "Sorry, I got a bit tangled up there. Could you ask that again, maybe in a shorter way?"
  },
  nl: {
    unavailable: 'Ik kan nu even niet nadenken, sorry! Je planner werkt gewoon door. Probeer het straks nog een keer.',
    confused: 'Sorry, ik raakte even de draad kwijt. Kun je het nog een keer vragen, misschien wat korter?'
  }
}

const STRICT_JSON_SCHEMA = (() => {
  const s = z.toJSONSchema(modelReplyStrictSchema, { target: 'draft-7', io: 'input' }) as Record<string, unknown>
  delete s.$schema
  delete s.additionalProperties
  return s
})()

/** Extracts the first JSON object from model text (tolerates ``` fences and chatter around it). */
export function extractJsonObject(raw: string): unknown | undefined {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return undefined
  }
}

function toContents(history: AgentRunInput['history'], message: string): Content[] {
  const trimmed = (history ?? []).slice(-MAX_HISTORY_MESSAGES)
  // Gemini conversations must start with the user.
  const firstUser = trimmed.findIndex((m) => m.role === 'user')
  const usable = firstUser < 0 ? [] : trimmed.slice(firstUser)
  const contents: Content[] = usable
    .filter((m) => m.text.trim())
    .map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text.slice(0, MAX_MESSAGE_CHARS) }] }))
  contents.push({ role: 'user', parts: [{ text: message.slice(0, MAX_MESSAGE_CHARS) }] })
  return contents
}

function fallback(locale: Locale, kind: 'unavailable' | 'confused', base: Omit<AgentResult, 'reply' | 'aiUnavailable'>, extra: Partial<AgentResult> = {}): AgentResult {
  return {
    ...base,
    reply: { replyText: FALLBACK_TEXT[locale][kind], intent: 'chat_only' },
    aiUnavailable: kind === 'unavailable',
    ...extra
  }
}

/**
 * Builds the validated reply from the model's JSON and the latest proposal.
 * - The payload always comes from the proposal (tool result), never from the model.
 * - intent chat_only from the model means "don't show the proposal".
 * - A non-chat intent without a proposal is downgraded to chat_only (nothing to show).
 */
function assembleReply(
  model: z.infer<typeof modelReplySchema>,
  proposal: Proposal | undefined,
  widgetMode: AgentReply['targetMode'],
  uiAction: AgentReply['uiAction'],
  warnings: string[]
): { reply: AgentReply; proposal?: Proposal } {
  if (model.intent === 'chat_only' || !proposal) {
    if (model.intent !== 'chat_only') warnings.push(`intent ${model.intent} without a proposal; downgraded to chat_only`)
    const targetMode = widgetMode ?? (model.targetMode === 'normal_day' ? 'normal_day' : undefined)
    return {
      reply: {
        replyText: model.replyText,
        intent: 'chat_only',
        ...(targetMode ? { targetMode } : {}),
        ...(uiAction ? { uiAction } : {})
      }
    }
  }
  if (proposal.intent !== model.intent) warnings.push(`model intent ${model.intent} replaced by proposal intent ${proposal.intent}`)
  const mergedUiAction = proposal.proposedItem
    ? { view: 'calendar' as const, focusDate: proposal.proposedItem.date, ...uiAction }
    : proposal.targetMode
      ? { view: 'calendar' as const, ...uiAction }
      : uiAction
  const reply: AgentReply = {
    replyText: model.replyText,
    intent: proposal.intent,
    ...(proposal.targetMode ? { targetMode: proposal.targetMode } : {}),
    ...(proposal.payload ? { payload: proposal.payload } : {}),
    ...(mergedUiAction ? { uiAction: mergedUiAction } : {})
  }
  return { reply, proposal }
}

export async function runAgent(input: AgentRunInput): Promise<AgentResult> {
  const { snapshot, profile } = input
  const base = { steps: 0, toolCalls: [] as ToolCallLog[], warnings: [] as string[], promptVersion: PROMPT_VERSION }

  let client: AgentModelClient
  try {
    client = input.client ?? createGeminiClient()
  } catch (err) {
    base.warnings.push(`client: ${err instanceof Error ? err.message : String(err)}`)
    return fallback(profile.locale, 'unavailable', base)
  }

  const systemInstruction = `${buildSystemPrompt()}\n\n${buildContextText(snapshot, profile)}`
  const declarations = buildFunctionDeclarations()
  const contents = toContents(input.history, input.message)
  let proposal: Proposal | undefined
  let widgetMode: AgentReply['targetMode']
  let uiAction: AgentReply['uiAction']

  for (let step = 1; step <= MAX_STEPS; step++) {
    base.steps = step
    const forceFinal = step === MAX_STEPS
    let turn
    try {
      turn = await client.generate({
        model: AGENT_MODEL,
        systemInstruction,
        contents,
        ...(forceFinal ? { responseJsonSchema: STRICT_JSON_SCHEMA } : { functionDeclarations: declarations })
      })
    } catch (err) {
      base.warnings.push(`gemini: ${err instanceof Error ? err.message : String(err)}`)
      return fallback(profile.locale, 'unavailable', base)
    }

    if (turn.functionCalls.length > 0 && !forceFinal) {
      contents.push(turn.content)
      const responses: Part[] = []
      turn.functionCalls.forEach((call, idx) => {
        if (idx >= MAX_CALLS_PER_STEP) {
          responses.push({ functionResponse: { id: call.id, name: call.name, response: { output: { ok: false, error: 'too_many_calls', message: 'Too many tool calls in one step' } } } })
          return
        }
        const outcome = executeTool(call.name, call.args, { snapshot, profile })
        base.toolCalls.push({ name: call.name, args: call.args, ok: outcome.ok })
        if (outcome.proposal) proposal = outcome.proposal // the latest successful proposal wins
        if (outcome.widgetMode) widgetMode = outcome.widgetMode
        if (outcome.uiAction) uiAction = outcome.uiAction
        responses.push({ functionResponse: { id: call.id, name: call.name, response: { output: outcome.result } } })
      })
      contents.push({ role: 'user', parts: responses })
      continue
    }

    // A final answer (or a forced one: any calls requested on the last step are ignored).
    const parsed = modelReplySchema.safeParse(extractJsonObject(turn.text))
    if (!parsed.success) {
      const plain = turn.text.trim()
      if (plain && !plain.includes('{') && plain.length <= 2000) {
        // Prose instead of JSON: still a usable chat answer, but never carries a proposal.
        base.warnings.push('final answer was plain text, not JSON')
        return { ...base, reply: { replyText: plain, intent: 'chat_only' }, aiUnavailable: false }
      }
      base.warnings.push('final answer was not valid JSON for the reply contract')
      return fallback(profile.locale, 'confused', base)
    }

    const { reply, proposal: used } = assembleReply(parsed.data, proposal, widgetMode, uiAction, base.warnings)
    const checked = agentReplySchema.safeParse(reply)
    if (!checked.success) {
      base.warnings.push('assembled reply failed validation')
      return fallback(profile.locale, 'confused', base)
    }
    return { ...base, reply, ...(used?.proposedItem ? { proposedItem: used.proposedItem } : {}), aiUnavailable: false }
  }

  // Unreachable (the last step always returns), kept for type safety.
  return fallback(profile.locale, 'confused', base)
}
