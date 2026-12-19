/**
 * Levi on the agent harness (server/harness). Same input and result as the old `runAgent` (removed),
 * so evals and the copilot route can use either.
 */
import type { Content } from '@google/genai'
import type { Locale } from '../../shared/types/planner'
import { createAgent, memoryStore, type AgentStore, type LlmClient, type Tool } from '../harness'
import { emptyState } from '../harness/memory'
import { LOAD_SKILL } from '../harness/skills'
import { claimsApplied, claimsDone, claimsSaving, NOTHING_CHANGED, REWRITE_AS_OFFER, REWRITE_AS_SAVING, SAVING_NOW } from './claims'
import { classifyGeminiError, createGeminiClient, describeGeminiError, type AgentModelClient } from './client'
import { AGENT_MODEL, MAX_CALLS_PER_STEP, MAX_HISTORY_MESSAGES, MAX_MESSAGE_CHARS, MAX_STEPS, PLANNING_THINKING_LEVEL } from './config'
import { buildContextText } from './context'
import { applyOutputGuardrails, checkInputGuardrails, validateProposalGuardrails } from './guardrails'
import { buildSystemPrompt, PROMPT_VERSION } from './prompts/system'
import type { Screen } from '../../shared/ui/components'
import { AGENT_SKILLS, isCheckinMessage } from './skills'
import { TOOLS, executeTool, type FunctionDeclarationLike } from './tools'
import {
  agentReplySchema,
  type AgentProgress,
  type AgentResult,
  type ApplyOption,
  type AgentRunInput,
  type MemoryOp,
  type Proposal,
  type ReportedIssue,
  type ToolContext
} from './types'

/** Extracts plain reply text from the model's final message (tolerates accidental JSON wrapper). */
export function extractReplyText(raw: string): string | undefined {
  const text = raw.trim()
  if (!text) return undefined
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text) as { replyText?: unknown; text?: unknown }
      if (typeof parsed.replyText === 'string' && parsed.replyText.trim()) return parsed.replyText.trim()
      if (typeof parsed.text === 'string' && parsed.text.trim()) return parsed.text.trim()
      return undefined
    } catch {
      return undefined
    }
  }
  return text
}

export interface LeviInput extends AgentRunInput {
  /** Persistent chat session. Without it, the turn runs in memory, seeded with `history`. */
  session?: { store: AgentStore; profileId: number; id?: string }
  /** Log thinking, tool calls and results to agent_debug_logs. */
  debug?: boolean
}

export type LeviResult = AgentResult & { sessionId?: string }

/** Stored as the "user message" of a check-in turn; the student never typed anything. */
export const CHECKIN_MARKER = '(The student opened the app. Levi starts the conversation.)'

const MEMORY_NOTE = `# Two kinds of memory
save_memory is for lasting facts about the student, useful in any future chat. update_state is only for this chat: facts collected so far and your plan for a multi-step task. Never store the same fact in both.`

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

const DEFAULT_PROPOSAL_REPLY: Record<Locale, string> = {
  en: "Here's my suggestion, check it below and tap apply if it looks good!",
  nl: 'Dit is mijn voorstel, kijk er hieronder even naar en tik op toepassen als het goed is!'
}

/** Pure read-only tools: identical calls within one turn return the cached result. */
const MEMOIZABLE = new Set(['get_agenda', 'get_exams', 'get_progress', 'get_topic_notes', 'get_setup'])

/** Tools of the harness itself that are not interesting in Levi's tool log. */
const HIDDEN_TOOLS = new Set(['update_state', 'read_tool_result'])

/** Puts the browser-held chat history into a throwaway in-memory session. */
async function sessionFromHistory(history: AgentRunInput['history']) {
  const store = memoryStore()
  const profileId = 0
  const { id } = await store.create(profileId)
  const turns: Array<{ user: string; replies: string[] }> = []
  for (const m of (history ?? []).slice(-MAX_HISTORY_MESSAGES)) {
    const text = m.text.trim().slice(0, MAX_MESSAGE_CHARS)
    if (!text) continue
    if (m.role === 'user') turns.push({ user: text, replies: [] })
    else turns.at(-1)?.replies.push(text)
  }
  for (const [index, t] of turns.entries()) {
    const contents: Content[] = [{ role: 'user', parts: [{ text: t.user }] }]
    if (t.replies.length) contents.push({ role: 'model', parts: t.replies.map((text) => ({ text })) })
    await store.saveTurn(id, { index, userText: t.user, reply: t.replies.join('\n'), contents }, emptyState())
  }
  return { store, profileId, id }
}

export async function runLevi(input: LeviInput): Promise<LeviResult> {
  const progress = (e: AgentProgress) => {
    try {
      input.onProgress?.(e)
    } catch {
      /* progress is best-effort */
    }
  }
  const locale = input.profile.locale
  const base = { steps: 0, toolCalls: [] as AgentResult['toolCalls'], warnings: [] as string[], promptVersion: `${PROMPT_VERSION}+harness` }
  const fallback = (kind: 'unavailable' | 'busy' | 'confused'): LeviResult => ({
    ...base,
    sessionId: input.session?.id,
    reply: { replyText: FALLBACK_TEXT[locale][kind], intent: 'chat_only' },
    aiUnavailable: kind !== 'confused'
  })

  const inputCheck = checkInputGuardrails(input.message, locale)
  base.warnings.push(...inputCheck.warnings)
  if (inputCheck.safetyReply) return { ...base, sessionId: input.session?.id, reply: inputCheck.safetyReply, skillsUsed: [], aiUnavailable: false }
  const message = inputCheck.sanitizedMessage
  const checkin = isCheckinMessage(message)

  let client: AgentModelClient
  try {
    client = input.client ?? createGeminiClient()
  } catch (err) {
    base.warnings.push(`client: ${err instanceof Error ? err.message : String(err)}`)
    return fallback('unavailable')
  }

  // What the tools produce during this turn.
  const ctx: ToolContext = {
    snapshot: input.snapshot,
    profile: input.profile,
    memories: input.memories ?? [],
    openProposal: checkin ? undefined : input.openProposal,
    // What the student is responding to and saying now; some tools only act on an explicit request.
    studentSaid: [...(input.history ?? []).slice(-2).map((m) => m.text), message].join('\n')
  }
  const skillsUsed: string[] = checkin ? ['proactive-checkin'] : []
  const memoryOps: MemoryOp[] = []
  let proposal: Proposal | undefined
  let applyOption: ApplyOption | undefined
  let screen: Screen | undefined
  let reportedIssue: ReportedIssue | undefined
  let callsThisStep = 0
  let finishReason: string | undefined
  let modelError: { error: unknown } | undefined
  const cache = new Map<string, ReturnType<typeof executeTool>>()
  const ran: AgentResult['toolCalls'] = []

  // load_skill comes from the harness, so loaded skills stay active for the rest of the chat.
  const tools: Tool<any>[] = TOOLS.filter((t) => t.name !== LOAD_SKILL).map((t) => ({
    name: t.name,
    description: t.description,
    schema: t.schema,
    run: (args) => {
      if (++callsThisStep > MAX_CALLS_PER_STEP) return { ok: false, error: 'too_many_calls', message: 'Too many tool calls in one step' }
      progress({ kind: 'tool', tool: t.name })
      const key = MEMOIZABLE.has(t.name) ? `${t.name}:${JSON.stringify(args)}` : undefined
      const outcome = (key && cache.get(key)) || executeTool(t.name, args, ctx)
      if (key && outcome.ok) cache.set(key, outcome)
      ran.push({ name: t.name, args, ok: outcome.ok })
      if (outcome.memoryOp) {
        memoryOps.push(outcome.memoryOp)
      }
      reportedIssue ??= outcome.issue
      if (t.name === 'show_screen' && !outcome.ok) {
        const msg = typeof outcome.result.message === 'string' ? outcome.result.message : 'invalid screen'
        reportedIssue ??= { category: 'wrong_or_bad_plan', severity: 1, summary: `show_screen rejected: ${msg.slice(0, 200)}` }
      }
      if (outcome.applyOption) applyOption = outcome.applyOption
      if (outcome.screen) screen = outcome.screen
      if (outcome.proposal) {
        // A new card replaces the one the student said yes to.
        proposal = outcome.proposal
        ctx.newProposal = true
        applyOption = undefined
      }
      return outcome.result
    }
  }))

  const llm: LlmClient = {
    async generate({ system, contents, tools: declarations, allowToolCalls, purpose, includeThoughts }) {
      if (purpose === 'summary') {
        return (await client.generate({ model: AGENT_MODEL, systemInstruction: system, contents })).content
      }
      base.steps++
      callsThisStep = 0
      const loaded = (contents.at(-1)?.parts ?? [])
        .map((p) => p.functionResponse)
        .filter((r) => r?.name === LOAD_SKILL && !r.response?.error)
      for (const r of loaded) {
        const id = (r!.response as { output: { loaded: string } }).output.loaded
        if (!skillsUsed.includes(id)) skillsUsed.push(id)
        progress({ kind: 'skill', id })
      }
      const planning = !allowToolCalls || loaded.length > 0
      progress({ kind: allowToolCalls ? 'thinking' : 'finalizing' })
      try {
        const turn = await client.generate({
          model: AGENT_MODEL,
          systemInstruction: system,
          contents,
          functionDeclarations: declarations as FunctionDeclarationLike[],
          includeThoughts,
          ...(planning ? { thinkingLevel: PLANNING_THINKING_LEVEL } : {}),
          ...(allowToolCalls ? {} : { forbidToolCalls: true })
        }, { onRetry: () => progress({ kind: 'retry' }) })
        finishReason = turn.finishReason
        if (turn.functionCalls.length === 0 && (applyOption ? claimsApplied(turn.text) : claimsDone(turn.text))) {
          base.warnings.push('guardrail: rewriting_done_claim')
          try {
            const rewritten = await client.generate({
              model: AGENT_MODEL,
              systemInstruction: system,
              contents: [...contents, turn.content, { role: 'user', parts: [{ text: applyOption ? REWRITE_AS_SAVING : REWRITE_AS_OFFER }] }],
              functionDeclarations: declarations as FunctionDeclarationLike[],
              forbidToolCalls: true
            })
            const text = extractReplyText(rewritten.text)
            if (text) return { role: 'model', parts: [{ text }] }
          } catch {
            /* compose() replaces the text if it still claims something was done */
          }
        }
        return turn.content
      } catch (error) {
        modelError = { error }
        throw error
      }
    }
  }

  /** Turns the model's text and whatever the tools produced into the reply the student sees. */
  const compose = (modelText: string): LeviResult => {
    // Proposals are re-checked against the deterministic rules before they can reach the UI.
    const violations = proposal ? validateProposalGuardrails(proposal, ctx.snapshot, ctx.profile) : []
    const safe = violations.length ? undefined : proposal

    let replyText = extractReplyText(modelText)
    if (!replyText) {
      if (applyOption) replyText = SAVING_NOW[locale]
      else if (safe) {
        base.warnings.push('final answer empty, used default proposal reply')
        replyText = DEFAULT_PROPOSAL_REPLY[locale]
      } else {
        base.warnings.push('final answer was empty or invalid')
        return fallback('confused')
      }
    }
    // Last line of defence. (Without a proposal, a saved memory is something that really did happen.)
    if (applyOption) {
      if (claimsApplied(replyText)) {
        base.warnings.push('guardrail: replaced_done_claim')
        replyText = SAVING_NOW[locale]
      }
    } else if ((claimsDone(replyText) && (safe || memoryOps.length === 0)) || claimsSaving(replyText)) {
      base.warnings.push('guardrail: replaced_done_claim')
      replyText = safe ? DEFAULT_PROPOSAL_REPLY[locale] : NOTHING_CHANGED[locale]
    }
    if (violations.length) base.warnings.push(`guardrail: dropped invalid proposal (${violations.join('; ')})`)

    const uiFromProposal = safe?.proposedItem
      ? { view: 'calendar' as const, focusDate: safe.proposedItem.date }
      : undefined
    const guarded = applyOutputGuardrails(
      {
        replyText,
        intent: safe?.intent ?? 'chat_only',
        ...(uiFromProposal ? { uiAction: uiFromProposal } : {})
      },
      { locale, hasProposal: Boolean(safe) }
    )
    base.warnings.push(...guarded.warnings)
    if (!agentReplySchema.safeParse(guarded.reply).success) {
      base.warnings.push('assembled reply failed validation')
      return fallback('confused')
    }
    return {
      ...base,
      reply: guarded.reply,
      ...(safe?.proposedItem ? { proposedItem: safe.proposedItem } : {}),
      ...(safe?.proposedSubjects ? { proposedSubjects: safe.proposedSubjects } : {}),
      ...(safe?.proposedChanges ? { proposedChanges: safe.proposedChanges } : {}),
      ...(safe?.proposeParams ? { proposeParams: safe.proposeParams } : {}),
      ...(applyOption ? { applyOption } : {}),
      ...(screen ? { screen } : {}),
      aiUnavailable: false
    }
  }

  const session = input.session ?? (await sessionFromHistory(input.history))
  const agent = createAgent({
    llm,
    store: session.store,
    instructions: `${buildSystemPrompt()}\n\n${MEMORY_NOTE}`,
    tools,
    skills: AGENT_SKILLS,
    workspace: false, // a kids' chat has no use for files or scripts
    showSkillCatalog: false, // the system prompt already lists them
    maxSteps: MAX_STEPS,
    // Levi's chats are short: a tight history keeps the cost per message down.
    compression: { keepTurns: 2, maxTurns: 6, maxChars: 20_000 }
  })

  let composed: LeviResult | undefined
  let sessionId = session.id
  try {
    const sent = await agent.send({
      message,
      profileId: session.profileId,
      sessionId: session.id,
      debug: input.debug,
      // For a check-in this adds the check-in instructions to this turn only; they are not stored.
      context: buildContextText(ctx.snapshot, ctx.profile, message, ctx.openProposal, ctx.memories),
      ...(checkin ? { storeAs: CHECKIN_MARKER } : {}),
      finalize: (text) => {
        composed = compose(text)
        return composed.reply.replyText
      }
    })
    sessionId = sent.sessionId
    base.toolCalls = sent.toolCalls
      .filter((c) => !HIDDEN_TOOLS.has(c.name))
      .map((c) => ({ name: c.name, args: c.args, ok: !c.response.error && (c.response.output as { ok?: boolean } | null)?.ok !== false }))
  } catch (err) {
    if (!modelError) throw err // a database problem is not "Gemini is down"
    base.warnings.push(describeGeminiError(modelError.error))
    // If a valid proposal was already made, only the closing sentence is missing: show the proposal.
    if (!applyOption && (!proposal || validateProposalGuardrails(proposal, ctx.snapshot, ctx.profile).length > 0)) {
      return fallback(classifyGeminiError(modelError.error).code === 'rate_limited' ? 'busy' : 'unavailable')
    }
    base.toolCalls = ran
    composed = compose('')
  }

  return {
    ...composed!,
    toolCalls: base.toolCalls,
    skillsUsed,
    sessionId: input.session ? sessionId : undefined,
    ...(memoryOps.length ? { memoryOps } : {}),
    ...(reportedIssue ? { reportedIssue } : {}),
    ...(finishReason ? { finishReason } : {})
  }
}
