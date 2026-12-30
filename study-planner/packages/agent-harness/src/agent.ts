import type { Content, Part } from '@google/genai'
import { z } from 'zod'
import { createContextManager, defaultCompression, type CompressionOptions, type HistoryView, type Operation } from './compression.ts'
import { Cancelled, orCancelled } from './cancel.ts'
import { classifyLlmError, replyText, type LlmClient, type LlmError, type LlmHooks, type LlmReply, type LlmRequest, type UsageTotals } from './llm.ts'
import { UPDATE_STATE, emptyState, openSteps, updateStateTool, type SessionState } from './memory.ts'
import { READ_TOOL_RESULT, messageKey, pageResult, readToolResultTool, resultKey } from './paging.ts'
import { expandPlaceholders } from './placeholders.ts'
import { CONTINUE, CUT_OFF, FINAL_STEP, LAYOUT_RULES, badPlaceholders, leaksNote, openPlan, placeholderRules, review, structuredAnswer as structuredAnswerNote } from './prompts.ts'
import { LOAD_SKILL, READ_SKILL_FILE, activateSkill, activeSkills, renderSkills, skillTools, type Skill } from './skills.ts'
import { memoryStore, type AgentStore } from './store.ts'
import { createTextStream, type TextEvent, type TextStream } from './stream.ts'
import { runTool, toDeclaration, type AnyTool, type OwnerId, type ToolContext } from './tools.ts'
import { READ_FILE, WORKSPACE_TOOLS, workspaceTools, type WorkspaceOptions } from './workspace.ts'

export interface AgentOptions {
  llm: LlmClient
  store: AgentStore
  /** Who the agent is and how it behaves. Keep it static, so the model can cache it. */
  instructions: string
  tools?: AnyTool[]
  skills?: readonly Skill[]
  /** Set to false if your instructions already list the skills. */
  showSkillCatalog?: boolean
  maxActiveSkills?: number
  /** Model calls per user message. The last one has to answer in text. */
  maxSteps?: number
  /** Tool results longer than this many characters are paged. */
  pageChars?: number
  compression?: Partial<CompressionOptions>
  /** Files and scripts for the agent. On by default (./agent-workspace, ./agent-scripts); false turns it off. */
  workspace?: WorkspaceOptions | false
  /** Tool calls run per model step. Further calls in the same step fail with `too_many_calls`. Default: no limit. */
  maxCallsPerStep?: number
  /** Limits for `send({ history })`: only the newest messages are used, each cut to this many characters. */
  historyLimits?: { maxMessages?: number; maxChars?: number }
  /** Hold an answer back once when the plan still has open steps and this message worked on it. Default: true. */
  remindOpenPlan?: boolean
  /**
   * Save the model's thought summaries with each turn (`contents` in the store), to see why it did something. They are
   * never sent back or counted, and `messages()` does not return them. Default: false.
   */
  keepThoughts?: boolean
  /**
   * Let the model insert stored tool results, saved facts and workspace files in its answer with a marker such as
   * `{{result:t0.r1|table}}`. For apps that show long lists, tables or documents. Default: false.
   */
  placeholders?: boolean
  /** Per-step model options, for example a higher thinking level after a skill was loaded or on the final step. */
  stepOptions?: (step: StepInfo) => Pick<LlmRequest, 'thinkingLevel'>
  /**
   * Looks at the model's text answer before it is saved. Return `{ retry: instruction }` to give the model one more
   * chance (a call without tools, with the instruction added); its new text replaces the answer if it is not empty.
   */
  reviewAnswer?: (answer: { text: string; toolCalls: readonly ToolCallRecord[] }) => { retry: string } | void
}

export interface StepInfo {
  /** 1-based. */
  step: number
  isLast: boolean
  /** Skills the model loaded in the previous step. */
  skillsJustLoaded: string[]
}

/** A file the user sends along with a message. Only the model call sees it; the history keeps just its name. */
export interface Attachment {
  mimeType: string
  /** Base64. */
  data: string
  name?: string
}

const MAX_ATTACHMENT_CHARS = 14_000_000 // about 10 MB of file, as base64

/** What the answer must look like: a zod schema, or a JSON Schema object (for example one sent by an API client). */
export type OutputSchema = z.ZodType | Record<string, unknown>

export interface SendInput {
  message: string
  attachments?: Attachment[]
  /** Ask for the final answer as JSON in this shape. It comes back as `data`. */
  schema?: OutputSchema
  profileId: OwnerId
  /** Omit to start a new session. An unknown id, or one of another profile, also starts a new one. */
  sessionId?: string
  /** Data that changes per request (the schedule, the open page, ...). Not stored. Goes in the user message, so no instructions here. */
  context?: string
  /** Your own instructions for this message only. Not stored. They go into the system instruction: never put user text in them. */
  instructions?: string
  /** Name of the user, shown to the model as data. */
  userName?: string
  /** The current date and time as the user would read it, for example "Tuesday 2026-12-22 10:15". Shown to the model as data. */
  now?: string
  /** Skills to switch on before the model is called. */
  activateSkills?: string[]
  /** Stored instead of `message`, for messages the user did not type. */
  storeAs?: string
  /** Turns the model's text into what the user will see; that is what gets stored as the reply. */
  finalize?: (text: string) => string
  /** Earlier chat held by the caller. Used only when there is no `sessionId`: it seeds a throwaway in-memory session. */
  history?: Array<{ role: 'user' | 'assistant'; text: string }>
  /** Progress signals for a UI. Never carries model text or tool arguments. Errors thrown by it are ignored. */
  onEvent?: (e: AgentEvent) => void
  /**
   * The answer while it is written. `reset` means: throw away what was shown, it was not the answer (words before a tool
   * call, or an answer that is being rewritten). At the end, everything since the last reset equals `text` of the result.
   * After a cancel the part that was shown stays; after a failure it is taken back.
   */
  onText?: (e: TextEvent) => void
  /** Abort it to cancel this message. `send` then returns status "cancelled" and saves nothing; tools that already ran are not undone. */
  signal?: AbortSignal
  /** Called after every tool call (built-in tools included) with the output the model gets. */
  onToolResult?: (call: ToolCallRecord) => void
  /** Called for failures that do not stop the message, so the app can log them. Errors thrown by it are ignored. */
  onProblem?: (p: Problem) => void
  /** Store every model request, response (with thinking), tool call and tool result for this message. */
  debug?: boolean
}

/**
 * compression_failed: tried again with the next message. judge_unusable: all tool results were kept; the error can quote
 * the conversation. debug_log_failed: a debug row was not stored.
 */
export interface Problem {
  kind: 'compression_failed' | 'judge_unusable' | 'debug_log_failed'
  error: unknown
}

export type AgentEvent =
  | { kind: 'thinking' }
  | { kind: 'tool'; tool: string }
  | { kind: 'skill'; id: string }
  | { kind: 'retry' }
  /** The older conversation is being condensed (an extra model call). */
  | { kind: 'compressing' }
  | { kind: 'finalizing' }

/**
 * ok: the model answered. busy: rate limited. unavailable: any other model failure (nothing is saved then).
 * empty: the model answered with no text (the turn is saved). cancelled: the caller aborted (nothing is saved).
 * The caller picks the words the user sees.
 */
export type SendStatus = 'ok' | 'busy' | 'unavailable' | 'empty' | 'cancelled'

export interface ToolCallRecord {
  name: string
  args: unknown
  /** false when the tool failed or its output says `ok: false`. */
  ok: boolean
  response: Record<string, unknown>
}

export interface SendResult {
  sessionId: string
  text: string
  status: SendStatus
  /** The model failure, when status is busy or unavailable. */
  error?: LlmError
  /** Model calls made for the conversation (summaries and structured answers excluded). */
  steps: number
  toolCalls: ToolCallRecord[]
  /** Skills loaded by the model during this message. */
  skillsUsed: string[]
  /** Why the last model call stopped, when the provider says. */
  finishReason?: string
  /** The structured answer, when `schema` was given and the model produced valid JSON. */
  data?: unknown
  /** Why there is no `data` although `schema` was given. The text answer and the saved turn are still fine. */
  dataError?: string
  /** Tokens over every model call for this message (summaries and structured answers included), as the provider reports them. */
  usage: UsageTotals
  /** How full the context budget was at the last call (1 = full), and the compression that ran for this message. */
  context: { fill: number; compressed: Operation[] }
}

export type Agent = ReturnType<typeof createAgent>


export function createAgent({
  llm, store, instructions, tools = [], skills = [],
  showSkillCatalog = true, maxActiveSkills = 2, maxSteps = 8, pageChars = 8_000, compression, workspace, historyLimits, maxCallsPerStep, stepOptions, reviewAnswer, remindOpenPlan = true, placeholders = false, keepThoughts = false
}: AgentOptions) {
  const files = workspace === false ? [] : workspaceTools(workspace)
  if (maxSteps < 1) throw new Error('maxSteps must be at least 1')
  const reserved = [UPDATE_STATE, READ_TOOL_RESULT, ...(skills.length ? [LOAD_SKILL, READ_SKILL_FILE] : []), ...(files.length ? WORKSPACE_TOOLS : [])]
  const own = [...tools, ...skills.flatMap((s) => s.tools ?? [])]
  const clash = own.find((t) => reserved.includes(t.name))
  if (clash) throw new Error(`"${clash.name}" is a built-in tool name`)
  const double = own.find((t, i) => own.findIndex((x) => x.name === t.name) !== i)
  if (double) throw new Error(`There are two tools called "${double.name}"`)

  async function send(input: SendInput): Promise<SendResult> {
    const emit = (e: AgentEvent) => {
      try {
        input.onEvent?.(e)
      } catch {
        /* progress is best-effort */
      }
    }
    const toolCalls: ToolCallRecord[] = []
    const skillsUsed: string[] = []
    let steps = 0
    let finishReason: string | undefined
    let failure: LlmError | undefined
    let sessionId = ''
    const usage: UsageTotals = { calls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, thoughtTokens: 0 }
    // Every model call goes through here, so a model failure can be told apart from a database or tool failure.
    const context: SendResult['context'] = { fill: 0, compressed: [] }
    let stream: TextStream | undefined
    const model: LlmClient = {
      async generate(request: LlmRequest, hooks?: LlmHooks): Promise<LlmReply> {
        try {
          const reply = await orCancelled(() => llm.generate(request, {
            ...hooks,
            onRetry: () => {
              emit({ kind: 'retry' })
              hooks?.onRetry?.()
            },
            ...(input.signal ? { signal: input.signal } : {})
          }), input.signal)
          addUsage(usage, { calls: 1, inputTokens: 0, cachedTokens: 0, outputTokens: 0, thoughtTokens: 0, ...reply.usage })
          return reply
        } catch (err) {
          if (input.signal?.aborted) throw new Cancelled()
          failure = classifyLlmError(err)
          throw new ModelFailure(`${failure.code}: ${failure.message}`)
        }
      }
    }
    try {
      const result = await converse(input, model, emit, toolCalls, skillsUsed, (id) => (sessionId = id), () => ++steps, (r) => (finishReason = r), usage, context, (s) => (stream = s))
      return { ...result, steps, usage, context, ...(finishReason ? { finishReason } : {}) }
    } catch (err) {
      // Nothing may arrive after `send` has returned. A cancelled answer stays as far as it came; a failed one is taken back.
      if (err instanceof Cancelled) await stream?.settle()
      else await stream?.finish('')
      if (err instanceof Cancelled) return { sessionId, text: '', status: 'cancelled', steps, toolCalls, skillsUsed, usage, context }
      if (!(err instanceof ModelFailure) || !failure) throw err
      return {
        sessionId, text: '', status: failure.code === 'rate_limited' ? 'busy' : 'unavailable', error: failure,
        steps, toolCalls, skillsUsed, usage, context, ...(finishReason ? { finishReason } : {})
      }
    }
  }

  async function converse(
    input: SendInput,
    llm: LlmClient,
    emit: (e: AgentEvent) => void,
    toolCalls: ToolCallRecord[],
    skillsUsed: string[],
    setSessionId: (id: string) => void,
    countStep: () => number,
    setFinish: (reason: string | undefined) => void,
    usage: UsageTotals,
    contextInfo: SendResult['context'],
    setStream: (stream: TextStream) => void
  ): Promise<Omit<SendResult, 'steps' | 'usage' | 'context'>> {
    const { profileId } = input
    const message = plainText(input.message)
    const attachments = input.attachments ?? []
    if (attachments.reduce((n, a) => n + a.data.length, 0) > MAX_ATTACHMENT_CHARS) throw new Error('The attached files are too large (limit about 10 MB).')
    // Chat history held by the caller goes into a throwaway in-memory session; nothing reaches the real store.
    const throwaway = !input.sessionId && input.history?.length ? memoryStore() : null
    const db = throwaway ?? store
    const session = throwaway
      ? await seedHistory(throwaway, input.history!, profileId, historyLimits)
      : (input.sessionId ? await db.load(input.sessionId, profileId) : null) ?? (await db.create(profileId))
    setSessionId(session.id)

    const state = session.state
    for (const id of input.activateSkills ?? []) activateSkill(state, id, maxActiveSkills)

    const report = (p: Problem) => {
      try {
        input.onProblem?.(p)
      } catch {
        /* logging is best-effort */
      }
    }
    const turnIndex = session.nextTurn
    const options = { ...defaultCompression, ...compression }
    const manager = createContextManager({
      turns: session.turns, state, llm, options, pageChars,
      onProblem: report,
      onCompress: (op) => {
        contextInfo.compressed.push(op)
        emit({ kind: 'compressing' })
      }
    })
    /** Everything of this message that read_tool_result can open, in full. The longer ones are saved with the turn. */
    const full: Record<string, string> = { [messageKey(turnIndex, 'user')]: message }
    const findResult = async (key: string) => (Object.hasOwn(full, key) ? full[key]! : manager.find(key) ?? (await db.toolResult(session.id, key)))

    const builtIn: AnyTool[] = [updateStateTool(state), readToolResultTool(pageChars, findResult), ...skillTools(skills, state, maxActiveSkills)]
    const steps: Content[] = []
    const log = async (step: number, kind: 'request' | 'response' | 'tool' | 'error', data: unknown) => {
      if (!input.debug) return
      try {
        await db.log(session.id, { turn: turnIndex, step, kind, data })
      } catch (err) {
        console.warn('[harness] debug log failed:', err instanceof Error ? err.message : err)
        report({ kind: 'debug_log_failed', error: err })
      }
    }

    /** Replaces markers in the model's text. What points to nothing is left as it is written. */
    const expand = (text: string) => expandPlaceholders(text, {
      result: findResult,
      memory: (key) => (Object.hasOwn(state.memory, key) ? state.memory[key] : undefined),
      ...(files.length ? {
        file: async (path: string) => {
          const { output } = await runTool(files, READ_FILE, { path }, toolContext())
          const file = output as { content?: string; truncated?: boolean } | undefined
          return file && !file.truncated ? file.content ?? null : null
        }
      } : {})
    })
    const stream = createTextStream(input.onText, placeholders ? async (text) => (await expand(text)).text : undefined)
    setStream(stream)
    /** Hooks for a call whose text may be the answer. */
    const streaming = (): LlmHooks => {
      if (!stream.active) return {}
      stream.begin()
      // After a cancel nothing more is shown, also when the client keeps sending.
      return { onText: (delta) => { if (!input.signal?.aborted) stream.push(delta) }, onRetry: () => stream.begin() }
    }
    const toolContext = (): ToolContext => ({
      profileId, sessionId: session.id, message, ...(input.context ? { context: input.context } : {}), ...(input.signal ? { signal: input.signal } : {}),
      state: structuredClone(state), toolCalls: [...toolCalls], addUsage: (u) => addUsage(usage, u)
    })

    const messagePart: Part = { text: message }
    const fileParts: Part[] = attachments.map((a) => ({ inlineData: { mimeType: a.mimeType, data: a.data } }))
    /** Parts of this message the window guard may shorten, with their keys. */
    const activeKeys = new Map<Part, string>([[messagePart, messageKey(turnIndex, 'user')]])
    let newestResults = new Set<Part>()
    let resultCount = 0
    const cache = new Map<string, Record<string, unknown>>()
    let skillsJustLoaded: string[] = []
    /** An answer that was held back for a second look, and what the model is told about it. For the next call only. */
    let held: { reply: LlmReply; note: string } | null = null
    /** Thoughts behind answers that were held back or rewritten; stored in front of what came next. */
    let earlierThoughts: Part[] = []
    const noted = { cutOff: false, openPlan: false, markers: false }
    let workedOnTask = false

    for (let step = 1; step <= maxSteps; step++) {
      const isLast = step === maxSteps
      countStep()
      emit({ kind: isLast ? 'finalizing' : 'thinking' })
      // A skill can bring its own tools; they are offered from the call after it was loaded.
      const allTools: AnyTool[] = [...tools, ...files, ...builtIn, ...activeSkills(skills, state).flatMap((s) => s.tools ?? [])]
      const declarations = allTools.map(toDeclaration)
      const toolChars = JSON.stringify(declarations).length
      // Everything that steers the model is ours and goes into the system instruction, the fixed part first. The user
      // message carries only data: the runtime block (rebuilt for every call, never stored) and what the user sent.
      const system = systemFor(
        instructions, LAYOUT_RULES, placeholders && placeholderRules(files.length > 0), renderSkills(skills, state, showSkillCatalog),
        input.instructions && `[FOR THIS MESSAGE]\n${input.instructions}`, held?.note, isLast && FINAL_STEP
      )
      const again: Content[] = held && replyText(held.reply) ? [asContent(held.reply), { role: 'user', parts: [{ text: CONTINUE }] }] : []
      const { prompt, fill } = await manager.prepare(
        (view) => ({
          fixedChars: system.length + toolChars,
          contents: [...view.messages, { role: 'user', parts: [{ text: renderRuntime(state, input, view) }, messagePart, ...fileParts] }, ...steps, ...again]
        }),
        activeKeys, newestResults
      )
      contextInfo.fill = fill
      const request = {
        system,
        contents: prompt.contents,
        tools: declarations,
        allowToolCalls: !isLast,
        ...stepOptions?.({ step, isLast, skillsJustLoaded }),
        ...(input.debug || keepThoughts ? { includeThoughts: true } : {})
      }
      await log(step, 'request', request)
      const started = Date.now()
      const heldReply: LlmReply | undefined = held && replyText(held.reply) ? held.reply : undefined
      const heldNote = held?.note
      if (held) earlierThoughts.push(...thoughtTexts(held.reply))
      held = null
      let reply: LlmReply
      try {
        reply = await llm.generate(request, streaming())
      } catch (err) {
        await log(step, 'error', { message: err instanceof Error ? err.message : String(err) })
        // The second look failed, but there already was an answer.
        if (!(err instanceof ModelFailure) || !heldReply) throw err
        reply = heldReply
        earlierThoughts = []
      }
      await log(step, 'response', { ms: Date.now() - started, parts: reply.parts, usage: reply.usage })
      const calls = (reply.parts ?? []).flatMap((p) => (p.functionCall ? [p.functionCall] : []))
      if (!calls.length && heldReply && (!replyText(reply) || leaksNote(replyText(reply), heldNote))) {
        reply = heldReply
        earlierThoughts = []
      }
      setFinish(reply.finishReason)

      // On the last step any tool calls are ignored: whatever text there is, is the answer.
      // It can be empty; the turn is still saved and the caller decides what to show.
      if (calls.length === 0 || isLast) {
        if (!isLast) {
          const cutOff = !replyText(reply) || reply.finishReason === 'MAX_TOKENS'
          const open = remindOpenPlan && workedOnTask ? openSteps(state) : []
          if (cutOff && !noted.cutOff) {
            noted.cutOff = true
            held = { reply, note: CUT_OFF }
            continue
          }
          if (placeholders && !noted.markers) {
            const { unresolved } = await expand(replyText(reply))
            if (unresolved.length) {
              noted.markers = true
              held = { reply, note: badPlaceholders(unresolved.slice(0, 5).map((m) => plainText(m).slice(0, 120))) }
              continue
            }
          }
          if (open.length && !noted.openPlan) {
            noted.openPlan = true
            held = { reply, note: openPlan(open.slice(0, 5).map((s) => plainText(s.title).replace(/\s+/g, ' ').slice(0, 80))) }
            continue
          }
        }
        if (calls.length === 0 && reviewAnswer) {
          const check = async (r: Content) => reviewAnswer({ text: placeholders ? (await expand(replyText(r))).text.trim() : replyText(r), toolCalls })
          const verdict = await check(reply)
          if (verdict) {
            try {
              const rewritten = await llm.generate({
                system: systemFor(system, review(verdict.retry)),
                contents: [...prompt.contents, asContent(reply), { role: 'user', parts: [{ text: CONTINUE }] }],
                tools: declarations,
                allowToolCalls: false,
                ...(keepThoughts ? { includeThoughts: true } : {})
              }, streaming())
              // A rewrite that is no better, or that repeats the note, is thrown away: the caller already knows what is wrong with the first answer.
              if (replyText(rewritten) && !leaksNote(replyText(rewritten), verdict.retry) && !(await check(rewritten))) {
                earlierThoughts.push(...thoughtTexts(reply), ...thoughtTexts(rewritten))
                reply = { role: 'model', parts: [{ text: replyText(rewritten) }] }
              }
            } catch (err) {
              if (!(err instanceof ModelFailure)) throw err // otherwise keep the first answer
            }
          }
        }
        // The history keeps the short marker; the user, `text` and the stored reply get the content.
        const text = placeholders ? (await expand(replyText(reply))).text.trim() : replyText(reply)
        await stream.finish(text)
        if (input.signal?.aborted) throw new Cancelled()
        steps.push(withThoughts(earlierThoughts, withoutCalls(reply)))
        // Files are not kept in the history (they would fill the database): only a note that they were there.
        const notes = attachments.map((a) => `[attached: ${a.name ?? a.mimeType}]`)
        const userText = [input.storeAs ?? input.message, ...notes].join('\n')
        const contents = forStore([{ role: 'user', parts: [{ text: plainText(userText) }] }, ...steps], keepThoughts)
        const shown = input.finalize ? input.finalize(text) : text
        full[messageKey(turnIndex, 'user')] = userText
        full[messageKey(turnIndex, 'reply')] = shown
        const toolResults = Object.fromEntries(Object.entries(full).filter(([, value]) => placeholders || value.length >= Math.min(MIN_STORED_CHARS, pageChars)))
        await db.saveTurn(session.id, { index: turnIndex, userText, reply: shown, contents, toolResults }, state)
        const result: Omit<SendResult, 'steps' | 'usage' | 'context'> = { sessionId: session.id, text, status: text ? 'ok' : 'empty', toolCalls, skillsUsed }
        if (input.schema) {
          try {
            Object.assign(result, await structuredAnswer(input.schema, [...prompt.contents, steps.at(-1)!], system, llm, log))
          } catch (err) {
            if (!(err instanceof ModelFailure || err instanceof Cancelled)) throw err
            result.dataError = err instanceof Cancelled ? 'Cancelled before the structured answer was ready.' : 'The model could not be reached for the structured answer.' // the turn is already saved
          }
        }
        return result
      }

      steps.push(withThoughts(earlierThoughts, asContent(reply)))
      earlierThoughts = []
      const forTools = toolContext()
      const run = (n: number): Promise<Record<string, unknown>> => {
        const name = calls[n]!.name ?? ''
        const owner = allTools.some((t) => t.name === name) ? undefined : skills.find((s) => s.tools?.some((t) => t.name === name))
        return owner ? Promise.resolve({ error: `The tool "${name}" comes with the skill "${owner.id}". Call ${LOAD_SKILL} for it first.` }) : runTool(allTools, name, calls[n]!.args, forTools)
      }
      const allowed = (n: number) => maxCallsPerStep === undefined || n < maxCallsPerStep
      // Tools run one by one, because they may depend on each other. Only those marked `parallel` start together.
      const early = new Map(calls.flatMap((c, n) => (allowed(n) && allTools.find((t) => t.name === c.name)?.parallel ? [[n, run(n)] as const] : [])))
      const responses: Part[] = []
      skillsJustLoaded = []
      for (const [n, call] of calls.entries()) {
        const name = call.name ?? ''
        const plumbing = name === UPDATE_STATE || name === READ_TOOL_RESULT
        workedOnTask ||= name !== READ_TOOL_RESULT
        if (!plumbing && name !== LOAD_SKILL) emit({ kind: 'tool', tool: name })
        const tool = allTools.find((t) => t.name === name)
        const cacheKey = tool?.cacheable ? `${name}:${JSON.stringify(call.args ?? {})}` : undefined
        const response = (cacheKey && cache.get(cacheKey)) ||
          (allowed(n) ? await orCancelled(() => early.get(n) ?? run(n), input.signal) : { error: `too_many_calls: at most ${maxCallsPerStep} tool calls per step` })
        const record: ToolCallRecord = { name, args: call.args, ok: !response.error && (response.output as { ok?: unknown } | null)?.ok !== false, response }
        // update_state and read_tool_result are plumbing; load_skill stays, it is a decision of the model.
        if (!plumbing) toolCalls.push(record)
        if (cacheKey && record.ok) cache.set(cacheKey, response)
        if (name === LOAD_SKILL && !response.error) {
          const id = (response.output as { loaded?: string } | null)?.loaded
          if (id) {
            if (!skillsUsed.includes(id)) skillsUsed.push(id)
            skillsJustLoaded.push(id)
            emit({ kind: 'skill', id })
          }
        }
        input.onToolResult?.(record)
        await log(step, 'tool', { name, args: call.args, response })
        // update_state is left out of the stored turn, so it has no number either (see resultsOf in compression.ts).
        const key = name === UPDATE_STATE ? undefined : resultKey(turnIndex, ++resultCount)
        const json = JSON.stringify(response)
        if (key) full[key] = json
        const stub = key && name !== READ_TOOL_RESULT ? pageResult(key, json, pageChars) : null
        // A paged result already shows its key; with markers the model needs the key of every result.
        const visible = stub ?? (placeholders && key && record.ok && !plumbing && name !== LOAD_SKILL ? { key, ...response } : response)
        const part: Part = { functionResponse: { id: call.id, name, response: visible } }
        if (key) activeKeys.set(part, key)
        responses.push(part)
      }
      newestResults = new Set(responses)
      steps.push({ role: 'user', parts: responses })
    }
    throw new Error('unreachable: the last step always answers')
  }

  return { send }
}

/** Tool results and messages shorter than this are never shortened, so they need no copy in the store. */
const MIN_STORED_CHARS = 300

function addUsage(total: UsageTotals, u: UsageTotals) {
  for (const k of ['calls', 'inputTokens', 'cachedTokens', 'outputTokens', 'thoughtTokens'] as const) total[k] += u[k]
}

/** Only what belongs in the conversation: finish reason and token use stay out of it. */
const asContent = ({ role, parts }: Content): Content => ({ role, parts })

/** Text from outside cannot open or close the runtime block, so nobody can fake one. */
const plainText = (text: string) => text.replace(/<(\s*\/?\s*runtime\b)/gi, '‹$1')

/** Thrown by the model wrapper in `send` once the failure is recorded. Never leaves the harness. */
class ModelFailure extends Error {}

/** Puts the caller's chat history into a fresh in-memory session. */
async function seedHistory(store: AgentStore, history: NonNullable<SendInput['history']>, profileId: OwnerId, limits: AgentOptions['historyLimits'] = {}) {
  const session = await store.create(profileId)
  const turns: Array<{ user: string; replies: string[] }> = []
  for (const m of limits.maxMessages ? history.slice(-limits.maxMessages) : history) {
    const text = m.text.trim().slice(0, limits.maxChars ?? Infinity)
    if (!text) continue
    if (m.role === 'user') turns.push({ user: text, replies: [] })
    else turns.at(-1)?.replies.push(text)
  }
  for (const [index, t] of turns.entries()) {
    const contents: Content[] = [{ role: 'user', parts: [{ text: t.user }] }]
    if (t.replies.length) contents.push({ role: 'model', parts: t.replies.map((text) => ({ text })) })
    await store.saveTurn(session.id, { index, userText: t.user, reply: t.replies.join('\n'), contents }, emptyState())
  }
  return (await store.load(session.id, profileId))!
}

/** One extra model call, after the answer is saved: the same answer again, as JSON in the requested shape. */
async function structuredAnswer(
  schema: OutputSchema,
  contents: Content[],
  system: string,
  llm: LlmClient,
  log: (step: number, kind: 'request' | 'response' | 'tool' | 'error', data: unknown) => Promise<void>
): Promise<Pick<SendResult, 'data' | 'dataError'>> {
  const zodSchema = schema instanceof z.ZodType ? schema : null
  const json = zodSchema ? (z.toJSONSchema(zodSchema, { target: 'draft-7', io: 'output' }) as Record<string, unknown>) : { ...schema }
  delete json.$schema
  let ask = 'Now give your final answer as JSON that follows the required format. Use only what you already found out in this conversation.'
  let error = ''
  for (let attempt = 1; attempt <= 2; attempt++) {
    const request = { system: systemFor(system, structuredAnswerNote(ask)), contents: [...contents, { role: 'user', parts: [{ text: CONTINUE }] }], tools: [], allowToolCalls: false, responseSchema: json }
    await log(100 + attempt, 'request', request)
    const reply = await llm.generate(request)
    await log(100 + attempt, 'response', { parts: reply.parts })
    try {
      const value: unknown = JSON.parse(replyText(reply))
      if (!zodSchema) return { data: value }
      const parsed = zodSchema.safeParse(value)
      if (parsed.success) return { data: parsed.data }
      error = z.prettifyError(parsed.error)
    } catch {
      error = 'The model did not return valid JSON.'
    }
    ask = `Your JSON was not accepted: ${error}\nGive the whole answer again as corrected JSON.`
  }
  return { dataError: error }
}

/** The system instruction for one call. The fixed part comes first, so changes later in it keep that part cacheable. */
function systemFor(base: string, ...extra: Array<string | string[] | false | null | undefined>): string {
  return [base, ...extra.flat()].filter(Boolean).join('\n\n')
}

/** Data only: it holds what users and tools wrote, so never instructions of ours. */
function renderRuntime(state: SessionState, input: SendInput, view: HistoryView): string {
  const memory = Object.entries(state.memory).map(([k, v]) => `- ${k}: ${v}`)
  const sections = [
    (input.now || input.userName) && [input.now && `Now: ${input.now}`, input.userName && `User: ${input.userName}`].filter(Boolean).join('\n'),
    input.context && `[CONTEXT]\n${input.context}`,
    view.prior && `[EARLIER IN THIS CHAT]\n${view.prior}`,
    state.plan.length > 0 && `[PLAN]\n${state.plan.map((s) => `- [${s.status}] ${s.title}`).join('\n')}`,
    memory.length > 0 && `[MEMORY]\n${memory.join('\n')}`
  ].filter(Boolean)
  return `<runtime>\n${plainText(sections.join('\n\n')) || '(no saved state)'}\n</runtime>`
}

function withoutCalls(content: Content): Content {
  const parts = (content.parts ?? []).filter((p) => !p.functionCall)
  return { role: 'model', parts: replyText({ parts }) ? parts : [...thoughtTexts(content), { text: '(no answer)' }] }
}

/** The readable thoughts without their signatures: a signature belongs to the exact reply it came with. */
const thoughtTexts = (content: Content): Part[] => (content.parts ?? []).flatMap((p) => (p.thought && p.text ? [{ thought: true, text: p.text }] : []))

const withThoughts = (thoughts: Part[], content: Content): Content => (thoughts.length ? { ...content, parts: [...thoughts, ...(content.parts ?? [])] } : content)

/** update_state calls only matter inside their own turn; their effect lives on in the session state. */
function forStore(contents: Content[], keepThoughts: boolean): Content[] {
  const out: Content[] = []
  for (const content of contents) {
    const parts = (content.parts ?? [])
      .filter((p) => p.functionCall?.name !== UPDATE_STATE && p.functionResponse?.name !== UPDATE_STATE)
      .flatMap((p) => {
        if (!p.thought || keepThoughts) return [p]
        return p.thoughtSignature ? [{ thought: true, thoughtSignature: p.thoughtSignature }] : []
      })
    if (parts.length === 0) continue
    const prev = out.at(-1)
    if (prev && prev.role === content.role) prev.parts!.push(...parts)
    else out.push({ role: content.role, parts: [...parts] })
  }
  return out
}
