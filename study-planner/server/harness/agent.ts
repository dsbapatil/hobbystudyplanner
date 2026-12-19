import type { Content, Part } from '@google/genai'
import { buildHistory, defaultCompression, type CompressionOptions } from './compression'
import { classifyLlmError, type LlmClient, type LlmError, type LlmReply, type LlmRequest } from './llm'
import { UPDATE_STATE, emptyState, updateStateTool, type SessionState } from './memory'
import { READ_TOOL_RESULT, pageResult, readToolResultTool } from './paging'
import { LOAD_SKILL, activateSkill, loadSkillTool, renderSkills, type Skill } from './skills'
import { memoryStore, type AgentStore } from './store'
import { runTool, toDeclaration, type AnyTool } from './tools'
import { WORKSPACE_TOOLS, workspaceTools, type WorkspaceOptions } from './workspace'
import { z } from 'zod'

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
  profileId: number
  /** Omit to start a new session. An unknown id, or one of another profile, also starts a new one. */
  sessionId?: string
  /** Anything that changes per request (today's date, the schedule, ...). Not stored. */
  context?: string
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
  /** Called after every tool call (built-in tools included) with the output the model gets. */
  onToolResult?: (call: ToolCallRecord) => void
  /** Store every model request, response (with thinking), tool call and tool result for this message. */
  debug?: boolean
}

export type AgentEvent =
  | { kind: 'thinking' }
  | { kind: 'tool'; tool: string }
  | { kind: 'skill'; id: string }
  | { kind: 'retry' }
  | { kind: 'finalizing' }

/**
 * ok: the model answered. busy: rate limited. unavailable: any other model failure (nothing is saved then).
 * empty: the model answered with no text (the turn is saved). The caller picks the words the user sees.
 */
export type SendStatus = 'ok' | 'busy' | 'unavailable' | 'empty'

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
}

export function createAgent({
  llm, store, instructions, tools = [], skills = [],
  showSkillCatalog = true, maxActiveSkills = 2, maxSteps = 8, pageChars = 8_000, compression, workspace, historyLimits, maxCallsPerStep, stepOptions, reviewAnswer
}: AgentOptions) {
  const files = workspace === false ? [] : workspaceTools(workspace)
  const reserved = [UPDATE_STATE, READ_TOOL_RESULT, ...(skills.length ? [LOAD_SKILL] : []), ...(files.length ? WORKSPACE_TOOLS : [])]
  const clash = tools.find((t) => reserved.includes(t.name))
  if (clash) throw new Error(`"${clash.name}" is a built-in tool name`)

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
    // Every model call goes through here, so a model failure can be told apart from a database or tool failure.
    const model: LlmClient = {
      async generate(request: LlmRequest): Promise<LlmReply> {
        try {
          return await llm.generate(request, { onRetry: () => emit({ kind: 'retry' }) })
        } catch (err) {
          failure = classifyLlmError(err)
          throw new ModelFailure()
        }
      }
    }
    try {
      const result = await converse(input, model, emit, toolCalls, skillsUsed, (id) => (sessionId = id), () => ++steps, (r) => (finishReason = r))
      return { ...result, steps, ...(finishReason ? { finishReason } : {}) }
    } catch (err) {
      if (!(err instanceof ModelFailure) || !failure) throw err
      return {
        sessionId, text: '', status: failure.code === 'rate_limited' ? 'busy' : 'unavailable', error: failure,
        steps, toolCalls, skillsUsed, ...(finishReason ? { finishReason } : {})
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
    setFinish: (reason: string | undefined) => void
  ): Promise<Omit<SendResult, 'steps'>> {
    const { message, profileId, context } = input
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

    const history = await buildHistory(session.turns, state, llm, { ...defaultCompression, ...compression })
    const paged: Record<string, string> = {}
    const findResult = async (key: string) => paged[key] ?? history.removed.get(key) ?? (await db.toolResult(session.id, key))

    const allTools: AnyTool[] = [
      ...tools,
      ...files,
      updateStateTool(state),
      readToolResultTool(pageChars, findResult),
      ...(skills.length ? [loadSkillTool([...skills], state, maxActiveSkills)] : [])
    ]
    const declarations = allTools.map(toDeclaration)
    const steps: Content[] = []
    const log = async (step: number, kind: 'request' | 'response' | 'tool' | 'error', data: unknown) => {
      if (!input.debug) return
      try {
        await db.log(session.id, { turn: session.nextTurn, step, kind, data })
      } catch (err) {
        console.warn('[harness] debug log failed:', err instanceof Error ? err.message : err)
      }
    }

    const cache = new Map<string, Record<string, unknown>>()
    let skillsJustLoaded: string[] = []
    for (let step = 1; step <= maxSteps; step++) {
      const isLast = step === maxSteps
      countStep()
      emit({ kind: isLast ? 'finalizing' : 'thinking' })
      // Runtime state is rebuilt for every call and never stored in the history.
      const user: Content = {
        role: 'user',
        parts: [
          { text: renderRuntime(state, skills, showSkillCatalog, context, isLast) },
          { text: message },
          ...attachments.map((a) => ({ inlineData: { mimeType: a.mimeType, data: a.data } }))
        ]
      }
      const request = {
        system: instructions,
        contents: [...history.contents, user, ...steps],
        tools: declarations,
        allowToolCalls: !isLast,
        ...stepOptions?.({ step, isLast, skillsJustLoaded }),
        ...(input.debug ? { includeThoughts: true } : {})
      }
      await log(step, 'request', request)
      const started = Date.now()
      let reply = await llm.generate(request).catch(async (err: unknown) => {
        await log(step, 'error', { message: err instanceof Error ? err.message : String(err) })
        throw err
      })
      await log(step, 'response', { ms: Date.now() - started, parts: reply.parts })
      setFinish(reply.finishReason)
      steps.push(reply)

      const calls = (reply.parts ?? []).flatMap((p) => (p.functionCall ? [p.functionCall] : []))
      // On the last step any tool calls are ignored: whatever text there is, is the answer.
      // It can be empty; the turn is still saved and the caller decides what to show.
      if (calls.length === 0 || isLast) {
        if (calls.length === 0 && reviewAnswer) {
          const verdict = reviewAnswer({ text: textOf(reply), toolCalls })
          if (verdict) {
            try {
              const again = await llm.generate({
                system: instructions,
                contents: [...request.contents, reply, { role: 'user', parts: [{ text: verdict.retry }] }],
                tools: declarations,
                allowToolCalls: false
              })
              if (textOf(again)) {
                reply = { role: 'model', parts: [{ text: textOf(again) }] }
                steps[steps.length - 1] = reply
              }
            } catch (err) {
              if (!(err instanceof ModelFailure)) throw err // otherwise keep the first answer
            }
          }
        }
        const text = textOf(reply)
        steps[steps.length - 1] = withoutCalls(reply)
        // Files are not kept in the history (they would fill the database): only a note that they were there.
        const notes = attachments.map((a) => `[attached: ${a.name ?? a.mimeType}]`)
        const userText = [input.storeAs ?? message, ...notes].join('\n')
        const contents = forReplay([{ role: 'user', parts: [{ text: userText }] }, ...steps])
        const shown = input.finalize ? input.finalize(text) : text
        await db.saveTurn(session.id, { index: session.nextTurn, userText, reply: shown, contents, toolResults: paged }, state)
        const result: Omit<SendResult, 'steps'> = { sessionId: session.id, text, status: text ? 'ok' : 'empty', toolCalls, skillsUsed }
        if (input.schema) {
          try {
            Object.assign(result, await structuredAnswer(input.schema, [...history.contents, user, ...steps], instructions, llm, log))
          } catch (err) {
            if (!(err instanceof ModelFailure)) throw err
            result.dataError = 'The model could not be reached for the structured answer.' // the turn is already saved
          }
        }
        return result
      }

      // One by one: tools may depend on each other or touch the same state.
      const responses: Part[] = []
      skillsJustLoaded = []
      for (const [n, call] of calls.entries()) {
        const name = call.name ?? ''
        if (name !== UPDATE_STATE && name !== READ_TOOL_RESULT && name !== LOAD_SKILL) emit({ kind: 'tool', tool: name })
        const tool = allTools.find((t) => t.name === name)
        const cacheKey = tool?.cacheable ? `${name}:${JSON.stringify(call.args ?? {})}` : undefined
        const response = (cacheKey && cache.get(cacheKey)) ||
          (maxCallsPerStep !== undefined && n >= maxCallsPerStep
            ? { error: `too_many_calls: at most ${maxCallsPerStep} tool calls per step` }
            : await runTool(allTools, name, call.args))
        const record: ToolCallRecord = { name, args: call.args, ok: !response.error && (response.output as { ok?: unknown } | null)?.ok !== false, response }
        // update_state and read_tool_result are plumbing; load_skill stays, it is a decision of the model.
        if (name !== UPDATE_STATE && name !== READ_TOOL_RESULT) toolCalls.push(record)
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
        const key = `t${session.nextTurn}.s${step}.${responses.length + 1}`
        const json = JSON.stringify(response)
        const stub = name === READ_TOOL_RESULT ? null : pageResult(key, json, pageChars)
        if (stub) paged[key] = json
        responses.push({ functionResponse: { id: call.id, name, response: stub ?? response } })
      }
      steps.push({ role: 'user', parts: responses })
    }
    throw new Error('maxSteps must be at least 1')
  }

  return { send }
}

/** Thrown by the model wrapper in `send` once the failure is recorded. Never leaves the harness. */
class ModelFailure extends Error {}

/** Puts the caller's chat history into a fresh in-memory session. */
async function seedHistory(store: AgentStore, history: NonNullable<SendInput['history']>, profileId: number, limits: AgentOptions['historyLimits'] = {}) {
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
    const request = { system, contents: [...contents, { role: 'user', parts: [{ text: ask }] }], tools: [], allowToolCalls: false, responseSchema: json }
    await log(100 + attempt, 'request', request)
    const reply = await llm.generate(request)
    await log(100 + attempt, 'response', { parts: reply.parts })
    try {
      const value: unknown = JSON.parse(textOf(reply))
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

function renderRuntime(state: SessionState, skills: readonly Skill[], showCatalog: boolean, context: string | undefined, isLast: boolean): string {
  const memory = Object.entries(state.memory).map(([k, v]) => `- ${k}: ${v}`)
  const sections = [
    context && `[CONTEXT]\n${context}`,
    ...renderSkills(skills, state, showCatalog),
    state.summary && `[EARLIER IN THIS CHAT]\n${state.summary}`,
    state.plan && `[PLAN]\n${state.plan}`,
    memory.length > 0 && `[MEMORY]\n${memory.join('\n')}`,
    isLast && '[FINAL STEP]\nNo more tool calls are possible. Answer the user now.'
  ].filter(Boolean)
  return `<runtime>\n${sections.join('\n\n') || '(no saved state)'}\n</runtime>`
}

function withoutCalls(content: Content): Content {
  const parts = (content.parts ?? []).filter((p) => !p.functionCall)
  return { role: 'model', parts: textOf({ parts }) ? parts : [{ text: '(no answer)' }] }
}

function textOf(content: Content): string {
  return (content.parts ?? []).filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim()
}

/** update_state calls only matter inside their own turn; their effect lives on in the session state. */
function forReplay(contents: Content[]): Content[] {
  const out: Content[] = []
  for (const content of contents) {
    // Thinking text is for the debug log only; it is not replayed.
    const parts = (content.parts ?? []).filter((p) => p.functionCall?.name !== UPDATE_STATE && p.functionResponse?.name !== UPDATE_STATE && !(p.thought && !p.thoughtSignature))
    if (parts.length === 0) continue
    const prev = out.at(-1)
    if (prev && prev.role === content.role) prev.parts!.push(...parts)
    else out.push({ role: content.role, parts: [...parts] })
  }
  return out
}
