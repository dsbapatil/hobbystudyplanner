/**
 * Levi on the agent harness (packages/agent-harness). Same input and result as the old `runAgent` (removed),
 * so evals and the copilot route can use either.
 */
import type { Content } from '@google/genai'
import type { Locale } from '../../shared/types/planner'
import { createAgent, describeLlmError, LOAD_SKILL, memoryStore, type AgentStore, type LlmClient, type Tool } from '../harness'
import { claimsApplied, claimsDone, claimsNoteSaved, claimsSaving, DRAFT_READY, NO_CARD, NOTHING_CHANGED, promisesCard, REWRITE_AS_OFFER, REWRITE_AS_SAVING, REWRITE_FOR_STUDENT, REWRITE_WITHOUT_CARD, SAVING_NOW, showsInternals } from './claims'
import { createLlm } from './llm'
import { MAX_ACTIVE_SKILLS, MAX_CALLS_PER_STEP, MAX_HISTORY_MESSAGES, MAX_MESSAGE_CHARS, MAX_STEPS, PLANNING_THINKING_LEVEL } from './config'
import { buildContextText } from './context'
import { applyOutputGuardrails, checkInputGuardrails, validateProposalGuardrails } from './guardrails'
import { buildSystemPrompt, PROMPT_VERSION } from './prompts/system'
import type { NoteDraft } from '../../shared/utils/notes'
import type { OpenTarget } from '../../shared/utils/open-target'
import { AGENT_SKILLS, isCheckinMessage, messageInstructions, SKILL_TOOL_NAMES, skillsForScreen } from './skills'
import { TOOLS, executeTool } from './tools'
import {
  agentReplySchema,
  type AgentProgress,
  type AgentResult,
  type ApplyOption,
  type AgentRunInput,
  type MemoryOp,
  type Proposal,
  type ReportedIssue,
  type SilentFailure,
  type ToolContext
} from './types'
import { plainText } from './plain-text'
import type { AiBlock } from './usage'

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
  /** The student is over a limit: no model call, but the safety replies still work. */
  block?: AiBlock
  /** Persistent chat session. Without it, the turn runs in memory, seeded with `history`. */
  session?: { store: AgentStore; profileId: number; id?: string }
  /** Log thinking, tool calls and results to agent_debug_logs. */
  debug?: boolean
  /** Check-in only: the one thing to talk about. */
  checkinAbout?: string
  /** Called for failures the chat survives: a crashed tool, compression, the debug log. */
  onFailure?: (failure: SilentFailure) => void
  /** The admin's version of the system prompt. Without it, the default from code is used. */
  customPrompt?: string
}

const describe = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String((err as { message?: unknown } | null)?.message ?? err))

export type LeviResult = AgentResult & { sessionId?: string }

/** Stored as the "user message" of a check-in turn; the student never typed anything. */
export const CHECKIN_MARKER = '(The student opened the app. Levi starts the conversation.)'

export const MEMORY_NOTE = `# Two kinds of memory
save_memory is for lasting facts about the student, useful in any future chat. update_state is only for this chat: facts collected so far and your plan for a multi-step task. Never store the same fact in both.`

const FALLBACK_TEXT: Record<Locale, { unavailable: string; busy: string; confused: string; resting: string }> = {
  en: {
    unavailable: "I can't reach my brain right now, sorry! Your planner still works as usual. Try asking me again in a bit.",
    busy: "I'm getting a lot of questions right now. Try again in a minute! Your planner still works as usual.",
    confused: "Sorry, I got a bit tangled up there. Could you ask that again, maybe in a shorter way?",
    resting: "I'm taking a break for now, we did a lot already! Your planner and your notes work as usual. Try me again tomorrow."
  },
  nl: {
    unavailable: 'Ik kan nu even niet nadenken, sorry! Je planner werkt gewoon door. Probeer het straks nog een keer.',
    busy: 'Ik krijg op dit moment veel vragen. Probeer het over een minuutje nog een keer! Je planner werkt gewoon door.',
    confused: 'Sorry, ik raakte even de draad kwijt. Kun je het nog een keer vragen, misschien wat korter?',
    resting: 'Ik neem nu even pauze, we hebben al veel gedaan! Je planner en je aantekeningen werken gewoon door. Probeer het morgen nog een keer.'
  }
}

const DEFAULT_PROPOSAL_REPLY: Record<Locale, string> = {
  en: "Here's my suggestion, check it below and tap apply if it looks good!",
  nl: 'Dit is mijn voorstel, kijk er hieronder even naar en tik op toepassen als het goed is!'
}

/** Pure read-only tools: identical calls within one turn are answered from the harness cache. */
const CACHEABLE = new Set(['get_agenda', 'get_exams', 'get_progress', 'get_topic_notes', 'get_setup'])

export async function runLevi(input: LeviInput): Promise<LeviResult> {
  const locale = input.profile.locale
  const base = { steps: 0, toolCalls: [] as AgentResult['toolCalls'], warnings: [] as string[], promptVersion: `${PROMPT_VERSION}${input.customPrompt ? '+custom' : ''}+harness` }
  const fallback = (kind: 'unavailable' | 'busy' | 'confused'): LeviResult => ({
    ...base,
    sessionId: input.session?.id,
    reply: { replyText: FALLBACK_TEXT[locale][kind], intent: 'chat_only' },
    aiUnavailable: kind !== 'confused'
  })

  const inputCheck = checkInputGuardrails(input.message, locale)
  base.warnings.push(...inputCheck.warnings)
  if (inputCheck.safetyReply) return { ...base, sessionId: input.session?.id, reply: inputCheck.safetyReply, skillsUsed: [], aiUnavailable: false }
  if (input.block) {
    base.warnings.push(`limit: ${input.block}`)
    return { ...base, sessionId: input.session?.id, reply: { replyText: FALLBACK_TEXT[locale][input.block === 'ai_resting' ? 'resting' : 'busy'], intent: 'chat_only' }, skillsUsed: [], aiUnavailable: false }
  }
  const message = inputCheck.sanitizedMessage
  const checkin = isCheckinMessage(message)

  let client: LlmClient
  try {
    client = input.client ?? createLlm()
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
  const activateSkills = skillsForScreen({ checkin, openCard: Boolean(ctx.openProposal?.options.length), ui: checkin ? undefined : input.uiContext })
  const skillsUsed: string[] = [...(checkin ? ['check-in'] : []), ...activateSkills]
  const memoryOps: MemoryOp[] = []
  let proposal: Proposal | undefined
  let applyOption: ApplyOption | undefined
  let screen: OpenTarget | undefined
  let noteDraft: NoteDraft | undefined
  let reportedIssue: ReportedIssue | undefined

  // load_skill comes from the harness, so loaded skills stay active for the rest of the chat.
  const tools: Tool<any>[] = TOOLS.filter((t) => t.name !== LOAD_SKILL).map((t) => ({
    name: t.name,
    description: t.description,
    schema: t.schema,
    cacheable: CACHEABLE.has(t.name),
    run: (args) => {
      const outcome = executeTool(t.name, args, ctx)
      if (outcome.crash !== undefined) input.onFailure?.({ code: 'tool_crashed', message: describe(outcome.crash), detail: { tool: t.name } })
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
      if (outcome.noteDraft) noteDraft = outcome.noteDraft
      if (outcome.proposal) {
        // A new card replaces the one the student said yes to.
        proposal = outcome.proposal
        ctx.newProposal = true
        applyOption = undefined
      }
      return outcome.result
    }
  }))

  /** Turns the model's text and whatever the tools produced into the reply the student sees. */
  const compose = (modelText: string): LeviResult => {
    // Proposals are re-checked against the deterministic rules before they can reach the UI.
    const violations = proposal ? validateProposalGuardrails(proposal, ctx.snapshot, ctx.profile) : []
    const safe = violations.length ? undefined : proposal

    let replyText = extractReplyText(modelText)
    if (replyText && showsInternals(replyText)) {
      base.warnings.push('guardrail: hid_internal_text')
      replyText = undefined
    }
    if (!replyText) {
      if (applyOption) replyText = SAVING_NOW[locale]
      else if (safe) {
        base.warnings.push('final answer empty, used default proposal reply')
        replyText = DEFAULT_PROPOSAL_REPLY[locale]
      } else if (noteDraft) {
        base.warnings.push('final answer empty, used default draft reply')
        replyText = DRAFT_READY[locale]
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
    } else if (noteDraft && !safe) {
      if (claimsNoteSaved(replyText) || claimsSaving(replyText)) {
        base.warnings.push('guardrail: replaced_done_claim')
        replyText = DRAFT_READY[locale]
      }
    } else if ((claimsDone(replyText) && (safe || memoryOps.length === 0)) || claimsSaving(replyText)) {
      base.warnings.push('guardrail: replaced_done_claim')
      replyText = safe ? DEFAULT_PROPOSAL_REPLY[locale] : NOTHING_CHANGED[locale]
    }
    else if (!safe && !ctx.openProposal && promisesCard(replyText)) {
      base.warnings.push('guardrail: replaced_card_promise')
      replyText = NO_CARD[locale]
    }
    if (violations.length) base.warnings.push(`guardrail: dropped invalid proposal (${violations.join('; ')})`)

    const uiFromProposal = safe?.proposedItem
      ? { view: 'calendar' as const, focusDate: safe.proposedItem.date }
      : undefined
    const guarded = applyOutputGuardrails(
      {
        replyText: plainText(replyText),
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
      ...(noteDraft ? { noteDraft } : {}),
      aiUnavailable: false
    }
  }

  const session = input.session ?? { store: memoryStore(), profileId: 0, id: undefined }
  const agent = createAgent({
    llm: client,
    store: session.store,
    instructions: `${buildSystemPrompt(input.customPrompt)}\n\n${MEMORY_NOTE}`,
    tools: tools.filter((t) => !SKILL_TOOL_NAMES.has(t.name)),
    skills: AGENT_SKILLS.map(({ toolNames, ...skill }) => ({ ...skill, tools: tools.filter((t) => toolNames?.includes(t.name)) })),
    maxActiveSkills: MAX_ACTIVE_SKILLS,
    workspace: false, // needs a writable disk, which Vercel does not have
    showSkillCatalog: false, // the system prompt already lists them
    maxSteps: MAX_STEPS,
    maxCallsPerStep: MAX_CALLS_PER_STEP,
    historyLimits: { maxMessages: MAX_HISTORY_MESSAGES, maxChars: MAX_MESSAGE_CHARS },
    // Planning matters after a skill is loaded (by Levi, or by the app for this message) and on the final answer.
    // A yes to a card needs no planning.
    stepOptions: ({ step, isLast, skillsJustLoaded }) => (isLast || skillsJustLoaded.length || (step === 1 && activateSkills.length && !ctx.openProposal) ? { thinkingLevel: PLANNING_THINKING_LEVEL } : {}),
    // The model must not say something was done when the student has not pressed Apply.
    // It must not point at a card that does not exist either.
    reviewAnswer: ({ text }) => {
      if (showsInternals(text)) {
        base.warnings.push('guardrail: internal_text')
        return { retry: REWRITE_FOR_STUDENT }
      }
      // Not worth another paid call: compose() puts the fixed sentence about the draft instead.
      if (noteDraft && !proposal && !applyOption) return
      if (!proposal && !applyOption && !ctx.openProposal && promisesCard(text)) {
        base.warnings.push('guardrail: rewriting_card_promise')
        return { retry: REWRITE_WITHOUT_CARD }
      }
      if (!(applyOption ? claimsApplied(text) : claimsDone(text))) return
      base.warnings.push('guardrail: rewriting_done_claim')
      return { retry: applyOption ? REWRITE_AS_SAVING : REWRITE_AS_OFFER }
    },
    // Levi's chats are short: a tight history keeps the cost per message down.
    compression: { keepTurns: 2, maxTurns: 6, contextTokens: 24_000 },
    // Finish a plan of several steps before answering. Can cost one more model call.
    remindOpenPlan: true,
    // placeholders stay off until the evals show that no raw tool data or ids reach the student.
    // For the admin session details only; students never get these.
    keepThoughts: true
  })

  let composed: LeviResult | undefined
  const sent = await agent.send({
    message,
    profileId: session.profileId,
    sessionId: session.id,
    // A stored session already holds the chat; the caller's history only matters without one.
    ...(input.session ? {} : { history: input.history }),
    debug: input.debug,
    onEvent: input.onProgress,
    // Of an unreadable judge answer only the name: its message quotes the chat.
    onProblem: ({ kind, error }) => input.onFailure?.({ code: kind, message: kind === 'judge_unusable' && error instanceof Error ? error.name : describe(error) }),
    context: buildContextText(ctx.snapshot, ctx.profile, ctx.openProposal, ctx.memories, checkin ? undefined : input.uiContext),
    activateSkills,
    // The check-in: our instructions, so never in the context, and for this message only.
    instructions: messageInstructions(message, input.checkinAbout),
    ...(checkin ? { storeAs: CHECKIN_MARKER } : {}),
    finalize: (text) => {
      composed = compose(text)
      return composed.reply.replyText
    }
  })
  const sessionId = sent.sessionId
  base.steps = sent.steps
  base.toolCalls = sent.toolCalls.map((c) => ({ name: c.name, args: c.args, ok: c.ok }))
  if (sent.status === 'busy' || sent.status === 'unavailable') {
    base.warnings.push(describeLlmError(sent.error))
    // If a valid proposal was already made, only the closing sentence is missing: show the proposal.
    if (!applyOption && !noteDraft && (!proposal || validateProposalGuardrails(proposal, ctx.snapshot, ctx.profile).length > 0)) {
      return fallback(sent.status)
    }
    composed = compose('')
  }

  return {
    ...composed!,
    steps: sent.steps,
    toolCalls: base.toolCalls,
    skillsUsed: [...skillsUsed, ...sent.skillsUsed.filter((id) => !skillsUsed.includes(id))],
    sessionId: input.session ? sessionId : undefined,
    ...(memoryOps.length ? { memoryOps } : {}),
    ...(reportedIssue ? { reportedIssue } : {}),
    ...(sent.finishReason ? { finishReason: sent.finishReason } : {})
  }
}
