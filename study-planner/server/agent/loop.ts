import type { Content, Part } from '@google/genai'
import type { Locale, ScheduleSnapshot, StudentProfile } from '../../shared/types/planner'
import { AGENT_MODEL, MAX_CALLS_PER_STEP, MAX_HISTORY_MESSAGES, MAX_MESSAGE_CHARS, MAX_STEPS, PLANNING_THINKING_LEVEL } from './config'
import { classifyGeminiError, createGeminiClient, describeGeminiError, type AgentModelClient } from './client'
import { buildContextText } from './context'
import { applyOutputGuardrails, checkInputGuardrails, validateProposalGuardrails } from './guardrails'
import { buildSystemPrompt, PROMPT_VERSION } from './prompts/system'
import { preloadedSkills } from './skills'
import { buildFunctionDeclarations, executeTool } from './tools'
import {
  agentReplySchema,
  type AgentProgress,
  type AgentReply,
  type AgentResult,
  type AgentRunInput,
  type MemoryOp,
  type Proposal,
  type ReportedIssue,
  type ToolCallLog
} from './types'

const FALLBACK_TEXT: Record<Locale, { unavailable: string; busy: string; confused: string }> = {
  en: {
    unavailable: "I can't reach my brain right now, sorry! Your planner still works as usual. Try asking me again in a bit.",
    busy: "I'm getting a lot of questions right now. Try again in a minute! Your planner still works as usual.",
    confused: "Sorry, I got a bit tangled up there. Could you ask that again, maybe in a shorter way?"
  },
  nl: {
    unavailable: 'Ik kan nu even niet nadenken, sorry! Je planner werkt gewoon door. Probeer het straks nog een keer.',
    busy: 'Ik krijg op dit moment veel vragen. Probeer het over een minuutje nog een keer! Je planner werkt gewoon door.',
    confused: 'Sorry, ik raakte even de draad kwijt. Kun je het nog een keer vragen, misschien wat korter?'
  }
}

/** Extracts plain-text reply from model output (tolerates stray code fences or legacy {"replyText": ...} JSON). */
export function extractReplyText(raw: string): string | undefined {
  const text = raw.trim().replace(/^```(?:\w+)?\s*/, '').replace(/\s*```$/, '').trim()
  if (!text) return undefined
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { replyText?: unknown }
      if (typeof parsed.replyText === 'string' && parsed.replyText.trim()) return parsed.replyText.trim()
      return undefined
    } catch {
      return undefined
    }
  }
  return text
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

function fallback(locale: Locale, kind: 'unavailable' | 'busy' | 'confused', base: Omit<AgentResult, 'reply' | 'aiUnavailable'>, extra: Partial<AgentResult> = {}): AgentResult {
  return {
    ...base,
    reply: { replyText: FALLBACK_TEXT[locale][kind], intent: 'chat_only' },
    aiUnavailable: kind === 'unavailable' || kind === 'busy',
    ...extra
  }
}

/**
 * Builds the validated reply from the model's plain text and the tool outputs.
 * - Intent, targetMode, payload, and uiAction always come from tools (never model-authored JSON).
 */
function assembleReply(
  replyText: string,
  proposal: Proposal | undefined,
  widgetMode: AgentReply['targetMode'],
  uiAction: AgentReply['uiAction']
): { reply: AgentReply; proposal?: Proposal } {
  if (!proposal) {
    return {
      reply: {
        replyText,
        intent: 'chat_only',
        ...(widgetMode ? { targetMode: widgetMode } : {}),
        ...(uiAction ? { uiAction } : {})
      }
    }
  }
  const mergedUiAction = proposal.proposedItem
    ? { view: 'calendar' as const, focusDate: proposal.proposedItem.date, ...uiAction }
    : proposal.targetMode
      ? { view: 'calendar' as const, ...uiAction }
      : uiAction
  const reply: AgentReply = {
    replyText,
    intent: proposal.intent,
    ...(proposal.targetMode ? { targetMode: proposal.targetMode } : widgetMode ? { targetMode: widgetMode } : {}),
    ...(proposal.payload ? { payload: proposal.payload } : {}),
    ...(mergedUiAction ? { uiAction: mergedUiAction } : {})
  }
  return { reply, proposal }
}

export async function runAgent(input: AgentRunInput): Promise<AgentResult> {
  const progress = (e: AgentProgress) => {
    try {
      input.onProgress?.(e)
    } catch {
      /* progress is best-effort and must never break the run */
    }
  }
  let workingSnapshot: ScheduleSnapshot = input.snapshot
  let workingProfile: StudentProfile = input.profile
  const base = { steps: 0, toolCalls: [] as ToolCallLog[], warnings: [] as string[], promptVersion: PROMPT_VERSION }

  const inputCheck = checkInputGuardrails(input.message, workingProfile.locale)
  base.warnings.push(...inputCheck.warnings)
  if (inputCheck.safetyReply) {
    return { ...base, reply: inputCheck.safetyReply, skillsUsed: [], aiUnavailable: false }
  }

  let client: AgentModelClient
  try {
    client = input.client ?? createGeminiClient()
  } catch (err) {
    base.warnings.push(`client: ${err instanceof Error ? err.message : String(err)}`)
    return fallback(workingProfile.locale, 'unavailable', base)
  }

  // Skills actually used this turn: the pre-injected check-in skill plus every successful load_skill call.
  const skillsUsed: string[] = preloadedSkills(inputCheck.sanitizedMessage).map((s) => s.id)
  const systemInstruction = `${buildSystemPrompt()}\n\n${buildContextText(workingSnapshot, workingProfile, inputCheck.sanitizedMessage)}`
  const declarations = buildFunctionDeclarations()
  const contents = toContents(input.history, inputCheck.sanitizedMessage)
  let proposal: Proposal | undefined
  let widgetMode: AgentReply['targetMode']
  let uiAction: AgentReply['uiAction']
  const memoryOps: MemoryOp[] = []
  let reportedIssue: ReportedIssue | undefined
  let skillJustLoaded = false

  for (let step = 1; step <= MAX_STEPS; step++) {
    base.steps = step
    const forceFinal = step === MAX_STEPS
    let turn
    progress({ kind: forceFinal ? 'finalizing' : 'thinking' })
    try {
      turn = await client.generate({
        model: AGENT_MODEL,
        systemInstruction,
        contents,
        // Planning-grade thinking after a skill was loaded and for the final answer; LOW otherwise.
        ...(forceFinal || skillJustLoaded ? { thinkingLevel: PLANNING_THINKING_LEVEL } : {}),
        ...(forceFinal ? {} : { functionDeclarations: declarations })
      }, { onRetry: () => progress({ kind: 'retry' }) })
    } catch (err) {
      base.warnings.push(describeGeminiError(err))
      return fallback(workingProfile.locale, classifyGeminiError(err).code === 'rate_limited' ? 'busy' : 'unavailable', base)
    }

    if (turn.functionCalls.length > 0 && !forceFinal) {
      contents.push(turn.content)
      skillJustLoaded = false
      const responses: Part[] = []
      turn.functionCalls.forEach((call, idx) => {
        if (idx >= MAX_CALLS_PER_STEP) {
          responses.push({ functionResponse: { id: call.id, name: call.name, response: { output: { ok: false, error: 'too_many_calls', message: 'Too many tool calls in one step' } } } })
          return
        }
        progress({ kind: 'tool', tool: call.name })
        const outcome = executeTool(call.name, call.args, { snapshot: workingSnapshot, profile: workingProfile })
        base.toolCalls.push({ name: call.name, args: call.args, ok: outcome.ok })
        if (call.name === 'load_skill' && outcome.ok) {
          const id = (call.args as { id?: unknown } | undefined)?.id
          if (typeof id === 'string' && !skillsUsed.includes(id)) skillsUsed.push(id)
          skillJustLoaded = true
          if (typeof id === 'string') progress({ kind: 'skill', id })
        }
        if (outcome.memoryOp) {
          memoryOps.push(outcome.memoryOp)
          if (outcome.memoryOp.kind === 'save' && outcome.memoryOp.defaultSlots) {
            const merged = { ...workingSnapshot.defaultSlots, ...outcome.memoryOp.defaultSlots }
            workingSnapshot = { ...workingSnapshot, defaultSlots: merged }
            workingProfile = { ...workingProfile, defaultSlots: merged }
          }
        }
        if (outcome.issue && !reportedIssue) reportedIssue = outcome.issue // max 1 per turn
        if (outcome.proposal) proposal = outcome.proposal // the latest successful proposal wins
        if (outcome.widgetMode) widgetMode = outcome.widgetMode
        if (outcome.uiAction) uiAction = outcome.uiAction
        responses.push({ functionResponse: { id: call.id, name: call.name, response: { output: outcome.result } } })
      })
      contents.push({ role: 'user', parts: responses })
      continue
    }

    // Plain-text final answer (or forced final step where any requested tool calls are ignored).
    const replyText = extractReplyText(turn.text)
    if (!replyText) {
      base.warnings.push('final answer was empty or invalid')
      return fallback(workingProfile.locale, 'confused', base, { skillsUsed, ...(memoryOps.length ? { memoryOps } : {}), ...(reportedIssue ? { reportedIssue } : {}) })
    }

    // Runtime proposal guardrail: verify any tool proposal against deterministic shared rules.
    let safeProposal = proposal
    if (safeProposal) {
      const violations = validateProposalGuardrails(safeProposal, workingSnapshot, workingProfile)
      if (violations.length > 0) {
        base.warnings.push(`guardrail: dropped invalid proposal (${violations.join('; ')})`)
        safeProposal = undefined
      }
    }

    const { reply: assembled, proposal: used } = assembleReply(replyText, safeProposal, widgetMode, uiAction)
    const guarded = applyOutputGuardrails(assembled, { locale: workingProfile.locale, hasProposal: Boolean(used) })
    base.warnings.push(...guarded.warnings)
    const checked = agentReplySchema.safeParse(guarded.reply)
    if (!checked.success) {
      base.warnings.push('assembled reply failed validation')
      return fallback(workingProfile.locale, 'confused', base, { skillsUsed, ...(memoryOps.length ? { memoryOps } : {}), ...(reportedIssue ? { reportedIssue } : {}) })
    }
    return {
      ...base,
      skillsUsed,
      reply: guarded.reply,
      ...(used?.proposedItem ? { proposedItem: used.proposedItem } : {}),
      ...(used?.proposedSubjects ? { proposedSubjects: used.proposedSubjects } : {}),
      ...(used?.proposedChanges ? { proposedChanges: used.proposedChanges } : {}),
      ...(memoryOps.length ? { memoryOps } : {}),
      ...(reportedIssue ? { reportedIssue } : {}),
      aiUnavailable: false
    }
  }

  // Unreachable (the last step always returns), kept for type safety.
  return fallback(workingProfile.locale, 'confused', base)
}
