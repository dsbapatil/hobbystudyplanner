import { z } from 'zod'
import type { StudentProfile } from '#shared/types/planner'
import { parseUiContext } from '#shared/utils/ui-context'
import { DEFAULT_SUBJECTS } from '#shared/utils/palette'
import { AGENT_MODEL, MAX_HISTORY_MESSAGES, MAX_MESSAGE_CHARS } from '../../agent/config'
import { checkinReason, resolveCopilotInput, saidRecently, type CheckinState } from '../../agent/checkin'
import { runLevi, type LeviResult } from '../../agent/levi'
import { loadMemories, persistMemoryOps } from '../../agent/memory'
import { neonStore, type LlmClient } from '../../harness'
import { progressPayload } from '../../agent/progress'
import { errorText } from '../../utils/error-log'
import type { AgentProgress, SilentFailure } from '../../agent/types'
import type { H3Event } from 'h3'
import type { ApiResponse } from '#shared/types/planner'
import type { AgentResult as AgentRunResult } from '../../agent/types'
import { logAgentIssue, messageSimilarity, type AgentIssue, type IssueCategory } from '../../utils/agent-issues'

const FALLBACK_PROFILE: StudentProfile = {
  name: 'Student',
  schoolYear: '',
  locale: 'en',
  subjects: [...DEFAULT_SUBJECTS],
  vocabLanguages: [],
  notes: ''
}

const bodySchema = z
  .object({
    today: isoDateSchema,
    message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS).optional(),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(MAX_MESSAGE_CHARS) }))
      .max(MAX_HISTORY_MESSAGES * 2)
      .optional(),
    /** Chat to continue. Missing or unknown ids start a new chat. */
    sessionId: z.string().max(64).optional(),
    /** The options card currently on the student's screen, so Levi can act on "yes, do A". */
    openProposal: z
      .object({
        options: z
          .array(
            z.object({
              id: z.enum(['a', 'b', 'c']),
              recommended: z.boolean(),
              lines: z.array(z.string().max(400)).max(120),
              warnings: z.array(z.string().max(400)).max(120)
            })
          )
          .max(3)
      })
      .optional(),
    /** What the student has on screen. Checked on its own (parseUiContext), so a bad one never blocks the question. */
    uiContext: z.unknown().optional(),
    /** Proactive check-in: the server substitutes the sentinel message and ignores message/history. */
    checkin: z.boolean().optional()
  })
  .refine((v) => v.checkin === true || v.message !== undefined, { path: ['message'], message: 'message required' })

type CopilotBody = z.infer<typeof bodySchema>

/** Switched with `npm run agent:debug -- on|off`. If the setting can't be read, logging stays off. */
async function agentDebugEnabled(): Promise<boolean> {
  try {
    const rows = await useDb()`SELECT value FROM app_config WHERE key = 'agent_debug'`
    return rows[0]?.value === true
  } catch (err) {
    await logError({ source: 'ai_copilot', code: 'debug_setting_not_read', message: errorText(err) })
    return false
  }
}

async function runCopilot(
  event: H3Event,
  profileId: number,
  b: CopilotBody,
  onProgress?: (e: AgentProgress) => void
): Promise<ApiResponse<Record<string, unknown>>> {
  // The daily check-in: once per student per day, and only when there is something to say.
  const checkinKey = `checkin:${profileId}`
  const day = dutchDay()
  const checkinState = b.checkin ? await claimDay<CheckinState>(checkinKey, day) : null
  if (b.checkin && !checkinState) return ok({ skipped: true })

  const [snapshot, profile, memories, customPrompt, limits] = await Promise.all([
    loadSnapshot(profileId, b.today),
    loadProfile(profileId),
    loadMemories(profileId),
    customPromptText(),
    checkAiLimits(profileId)
  ])
  const { geminiApiKey } = serverConfig()

  const reason = b.checkin ? checkinReason(snapshot) : null
  if (b.checkin) {
    if (!geminiApiKey || limits.block || limits.overBudget || !reason || saidRecently(reason, checkinState!, day)) return ok({ skipped: true })
    await saveDaily(checkinKey, { key: reason.key, saidOn: day })
  }

  const input = resolveCopilotInput(b)
  const isCheckin = b.checkin === true
  const agentInput = {
    message: input.message,
    history: input.history,
    snapshot,
    profile: profile ?? FALLBACK_PROFILE,
    memories,
    block: limits.block ?? undefined,
    openProposal: isCheckin ? undefined : b.openProposal,
    uiContext: isCheckin ? undefined : parseUiContext(b.uiContext),
    onProgress
  }
  const debug = await agentDebugEnabled()
  const onFailure = (f: SilentFailure) => void logError({ source: 'ai_copilot', route: '/api/ai/copilot', method: 'POST', ...f, profileId }, { event, background: true })
  const ask = (client?: LlmClient): Promise<LeviResult> =>
    runLevi({ ...agentInput, client, debug, customPrompt, checkinAbout: reason?.about, onFailure, session: { store: neonStore(useDb()), profileId, id: b.sessionId } })
  const result = geminiApiKey ? await withUsage({ apiKey: geminiApiKey, feature: isCheckin ? 'checkin' : 'chat', profileId }, ask) : await ask()

  // A greeting that failed is no message: the student did not ask anything.
  const silent = isCheckin && result.aiUnavailable
  let settingsUpdated = false
  if (result.memoryOps?.length) {
    const persisted = await persistMemoryOps(profileId, result.memoryOps)
    settingsUpdated = persisted.settingsUpdated
  }
  const remembered = (result.memoryOps ?? [])
    .filter((op): op is Extract<typeof op, { kind: 'save' }> => op.kind === 'save')
    .map((op) => op.content)

  if (result.aiUnavailable) {
    // Provider error summary only (code/status/message); never user text or profile data.
    const w = result.warnings.find((x) => x.startsWith('llm:') || x.startsWith('client:')) ?? 'unknown'
    console.warn(`[copilot] ai unavailable: ${w.replace(/^llm:/, '').replace(/\s+/g, ' ').slice(0, 300)}`)
  } else if (result.warnings.length > 0) console.warn('[copilot]', result.warnings)

  // Developer error log: provider failures and invalid final answers only (never user text).
  const providerWarning = result.warnings.find((x) => x.startsWith('llm:') || x.startsWith('client:'))
  const invalidAnswer = result.warnings.some((x) => x === 'final answer was empty or invalid' || x === 'assembled reply failed validation')
  if (providerWarning || result.aiUnavailable || invalidAnswer) {
    const m = /^llm:(\w+):\s*(?:(\d{3})\s)?(.*)$/s.exec(providerWarning ?? '')
    const detail = {
      steps: result.steps,
      promptVersion: result.promptVersion,
      model: AGENT_MODEL,
      ...(result.finishReason ? { finishReason: result.finishReason } : {}),
      ...(invalidAnswer ? { warnings: result.warnings.filter((x) => !x.startsWith('llm:') && !x.startsWith('client:')).map((x) => x.slice(0, 200)).slice(0, 5) } : {})
    }
    void logError(
      providerWarning || result.aiUnavailable
        ? {
            source: 'ai_copilot',
            route: '/api/ai/copilot',
            method: 'POST',
            status: m?.[2] ? Number(m[2]) : null,
            code: m?.[1] ?? (providerWarning?.startsWith('client:') ? 'client_error' : 'unavailable'),
            message: m?.[3] ?? providerWarning ?? 'ai unavailable',
            detail,
            profileId
          }
        : { source: 'ai_copilot', route: '/api/ai/copilot', method: 'POST', code: 'invalid_answer', detail, profileId },
      { event }
    )
  }
  if (!isCheckin) void logTurnIssues(event, b, result, profile ?? FALLBACK_PROFILE, input.message)
  if (silent) return ok({ skipped: true })
  return ok({
    ...result.reply,
    ...(result.sessionId ? { sessionId: result.sessionId } : {}),
    ...(result.proposedItem ? { proposedItem: result.proposedItem } : {}),
    ...(result.proposedSubjects ? { proposedSubjects: result.proposedSubjects } : {}),
    ...(result.proposedChanges ? { proposedChanges: result.proposedChanges } : {}),
    ...(result.proposeParams ? { proposeParams: result.proposeParams } : {}),
    ...(result.applyOption ? { applyOption: result.applyOption } : {}),
    ...(result.screen ? { screen: result.screen } : {}),
    ...(result.noteDraft ? { noteDraft: result.noteDraft } : {}),
    ...(remembered.length ? { remembered } : {}),
    ...(settingsUpdated ? { settingsUpdated: true } : {})
  })
}

/** Non-technical agent problems (Levi's own report_issue + code signals) -> agent_issues. Never throws. */
async function logTurnIssues(event: H3Event, b: CopilotBody, result: AgentRunResult, profile: StudentProfile, message: string) {
  try {
    const list: Array<Pick<AgentIssue, 'source' | 'category' | 'severity' | 'summary' | 'detail'>> = []
    if (result.reportedIssue) {
      list.push({ source: 'levi', category: result.reportedIssue.category as IssueCategory, severity: result.reportedIssue.severity, summary: result.reportedIssue.summary })
    }
    if (result.warnings.some((x) => x === 'final answer was empty or invalid' || x === 'assembled reply failed validation')) {
      list.push({ source: 'signal', category: 'could_not_help', severity: 2, summary: 'Levi gave an invalid answer and showed the fallback reply', detail: { signal: 'confused_fallback' } })
    }
    if (result.warnings.some((x) => x.startsWith('guardrail: crisis_wellbeing_trigger'))) {
      list.push({ source: 'signal', category: 'out_of_scope', severity: 1, summary: 'Safety reply shown (wellbeing guardrail)', detail: { signal: 'safety_reply' } })
    }
    const prev = (b.history ?? []).filter((m) => m.role === 'user').slice(-2).find((m) => messageSimilarity(message, m.text) >= 0.8)
    if (prev) {
      list.push({ source: 'signal', category: 'repeated_request', severity: 2, summary: 'Student repeated nearly the same request', detail: { signal: 'repeat', previousMessage: prev.text.slice(0, 500) } })
    }
    if (list.length === 0) return
    const names = await loadProfileNames(profile.name)
    for (const i of list) {
      void logAgentIssue(
        { ...i, intent: result.reply.intent, tools: result.toolCalls.map((t) => t.name), promptVersion: result.promptVersion, locale: profile.locale, studentMessage: message, leviReply: result.reply.replyText, names },
        { event: event as never }
      )
    }
  } catch (err) {
    void logError({ source: 'agent_issues', code: 'issue_not_saved', message: errorText(err) }, { event, background: true })
  }
}

const enc = new TextEncoder()
const sse = (name: string, data: unknown) => enc.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)

  const wantsStream = (getRequestHeader(event, 'accept') ?? '').includes('text/event-stream')
  if (!wantsStream) return (await runCopilot(event, profileId, b)) as ApiResponse<never>

  // SSE: progress events carry only { kind, key } (a fixed translation key); the final `result` event
  // carries the same envelope as the JSON path.
  setResponseHeaders(event, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  })
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let closed = false
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: Uint8Array) => {
        if (closed) return
        try {
          controller.enqueue(chunk)
        } catch {
          closed = true
        }
      }
      send(enc.encode(': open\n\n'))
      heartbeat = setInterval(() => send(enc.encode(': ping\n\n')), 10_000)
      let envelope: ApiResponse<unknown>
      try {
        envelope = await runCopilot(event, profileId, b, (e) => send(sse('progress', progressPayload(e))))
      } catch (err) {
        console.error('[copilot] stream error', err)
        void logError(
          { source: 'api', route: '/api/ai/copilot', method: 'POST', status: 500, code: 'server_error', message: err instanceof Error ? `${err.name}: ${err.message}` : String(err), profileId },
          { event }
        )
        envelope = { ok: false, error: 'server_error' }
      }
      send(sse('result', envelope))
      clearInterval(heartbeat)
      if (!closed) {
        closed = true
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      }
    },
    cancel() {
      closed = true
      clearInterval(heartbeat)
    }
  })
  return stream as unknown as ApiResponse<never>
})
