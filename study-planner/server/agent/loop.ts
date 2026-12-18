import type { Content, Part } from '@google/genai'
import type { Locale, ScheduleSnapshot, StudentProfile } from '../../shared/types/planner'
import { AGENT_MODEL, MAX_CALLS_PER_STEP, MAX_HISTORY_MESSAGES, MAX_MESSAGE_CHARS, MAX_STEPS, PLANNING_THINKING_LEVEL } from './config'
import { classifyGeminiError, createGeminiClient, describeGeminiError, type AgentModelClient } from './client'
import { buildContextText } from './context'
import { claimsApplied, SAVING_NOW } from './claims'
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
  type ApplyOption,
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

const FINAL_NUDGE = 'Tool budget used. Reply to the student now in plain text, in their language. Do not call tools.'

const DEFAULT_PROPOSAL_REPLY: Record<Locale, string> = {
  en: "Here's my suggestion, check it below and tap apply if it looks good!",
  nl: 'Dit is mijn voorstel, kijk er hieronder even naar en tik op toepassen als het goed is!'
}

/** Pure read-only tools: identical calls within one turn return the cached result. */
const MEMOIZABLE_TOOLS: ReadonlySet<string> = new Set([
  'get_schedule', 'get_exams', 'get_progress', 'get_item_notes'
])

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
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
 * - Intent, targetMode, payload, and uiAction always come from the proposal (never model-authored JSON).
 */
function assembleReply(
  replyText: string,
  proposal: Proposal | undefined
): { reply: AgentReply; proposal?: Proposal } {
  if (!proposal) {
    return {
      reply: { replyText, intent: 'chat_only' }
    }
  }
  const mergedUiAction = proposal.proposedItem
    ? { view: 'calendar' as const, focusDate: proposal.proposedItem.date }
    : proposal.targetMode
      ? { view: 'calendar' as const }
      : undefined
  const reply: AgentReply = {
    replyText,
    intent: proposal.intent,
    ...(proposal.targetMode ? { targetMode: proposal.targetMode } : {}),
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
  const workingSnapshot: ScheduleSnapshot = input.snapshot
  const workingProfile: StudentProfile = input.profile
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
  const systemInstruction = `${buildSystemPrompt()}\n\n${buildContextText(workingSnapshot, workingProfile, inputCheck.sanitizedMessage, input.openProposal)}`
  const declarations = buildFunctionDeclarations()
  const contents = toContents(input.history, inputCheck.sanitizedMessage)
  let proposal: Proposal | undefined
  let applyOption: ApplyOption | undefined
  const memoryOps: MemoryOp[] = []
  let reportedIssue: ReportedIssue | undefined
  let skillJustLoaded = false
  const toolCache = new Map<string, ReturnType<typeof executeTool>>()
  let lastFinishReason: string | undefined

  for (let step = 1; step <= MAX_STEPS; step++) {
    base.steps = step
    const forceFinal = step === MAX_STEPS
    let turn
    progress({ kind: forceFinal ? 'finalizing' : 'thinking' })
    if (forceFinal && step > 1) {
      // Merge the nudge into the trailing user (functionResponse) turn to keep role alternation valid.
      const last = contents.at(-1)
      if (last?.role === 'user') last.parts = [...(last.parts ?? []), { text: FINAL_NUDGE }]
      else contents.push({ role: 'user', parts: [{ text: FINAL_NUDGE }] })
    }
    try {
      turn = await client.generate({
        model: AGENT_MODEL,
        systemInstruction,
        contents,
        // Planning-grade thinking after a skill was loaded and for the final answer; LOW otherwise.
        ...(forceFinal || skillJustLoaded ? { thinkingLevel: PLANNING_THINKING_LEVEL } : {}),
        functionDeclarations: declarations,
        ...(forceFinal ? { forbidToolCalls: true } : {})
      }, { onRetry: () => progress({ kind: 'retry' }) })
    } catch (err) {
      base.warnings.push(describeGeminiError(err))
      return fallback(workingProfile.locale, classifyGeminiError(err).code === 'rate_limited' ? 'busy' : 'unavailable', base)
    }

    lastFinishReason = turn.finishReason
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
        const memoKey = MEMOIZABLE_TOOLS.has(call.name) ? `${call.name}:${stableStringify(call.args)}` : undefined
        const cached = memoKey ? toolCache.get(memoKey) : undefined
        const outcome = cached ?? executeTool(call.name, call.args, { snapshot: workingSnapshot, profile: workingProfile, openProposal: input.openProposal, newProposal: proposal !== undefined })
        if (memoKey && !cached && outcome.ok) toolCache.set(memoKey, outcome)
        base.toolCalls.push({ name: call.name, args: call.args, ok: outcome.ok })
        if (call.name === 'load_skill' && outcome.ok) {
          const id = (call.args as { id?: unknown } | undefined)?.id
          if (typeof id === 'string' && !skillsUsed.includes(id)) skillsUsed.push(id)
          skillJustLoaded = true
          if (typeof id === 'string') progress({ kind: 'skill', id })
        }
        if (outcome.memoryOp) {
          memoryOps.push(outcome.memoryOp)
        }
        if (outcome.issue && !reportedIssue) reportedIssue = outcome.issue // max 1 per turn
        if (outcome.applyOption) applyOption = outcome.applyOption
        if (outcome.proposal) {
          proposal = outcome.proposal // the latest successful proposal wins
          applyOption = undefined // and replaces the card the student said yes to
        }
        responses.push({ functionResponse: { id: call.id, name: call.name, response: { output: outcome.result } } })
      })
      contents.push({ role: 'user', parts: responses })
      continue
    }

    // Plain-text final answer (or forced final step where any requested tool calls are ignored).
    let replyText = extractReplyText(turn.text)
    if (!replyText) {
      const hasValidProposal = proposal !== undefined && validateProposalGuardrails(proposal, workingSnapshot, workingProfile).length === 0
      if (applyOption) {
        replyText = SAVING_NOW[workingProfile.locale]
      } else if (hasValidProposal) {
        base.warnings.push('final answer empty, used default proposal reply')
        replyText = DEFAULT_PROPOSAL_REPLY[workingProfile.locale]
      } else {
        base.warnings.push('final answer was empty or invalid')
        return fallback(workingProfile.locale, 'confused', base, { skillsUsed, ...(memoryOps.length ? { memoryOps } : {}), ...(reportedIssue ? { reportedIssue } : {}), ...(lastFinishReason ? { finishReason: lastFinishReason } : {}) })
      }
    }

    if (applyOption && claimsApplied(replyText)) replyText = SAVING_NOW[workingProfile.locale]

    // Runtime proposal guardrail: verify any tool proposal against deterministic shared rules.
    let safeProposal = proposal
    if (safeProposal) {
      const violations = validateProposalGuardrails(safeProposal, workingSnapshot, workingProfile)
      if (violations.length > 0) {
        base.warnings.push(`guardrail: dropped invalid proposal (${violations.join('; ')})`)
        safeProposal = undefined
      }
    }

    const { reply: assembled, proposal: used } = assembleReply(replyText, safeProposal)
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
      ...(used?.proposeParams ? { proposeParams: used.proposeParams } : {}),
      ...(applyOption ? { applyOption } : {}),
      ...(memoryOps.length ? { memoryOps } : {}),
      ...(reportedIssue ? { reportedIssue } : {}),
      ...(lastFinishReason ? { finishReason: lastFinishReason } : {}),
      aiUnavailable: false
    }
  }

  // Unreachable (the last step always returns), kept for type safety.
  return fallback(workingProfile.locale, 'confused', base)
}
