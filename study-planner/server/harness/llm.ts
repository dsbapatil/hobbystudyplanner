import { FunctionCallingConfigMode, GoogleGenAI, type Content, type FunctionDeclaration, type ThinkingLevel } from '@google/genai'

export interface LlmRequest {
  system: string
  contents: Content[]
  tools: FunctionDeclaration[]
  /** false = the model must answer in text now. */
  allowToolCalls: boolean
  /** Set on housekeeping calls that are not a step of the conversation. */
  purpose?: 'summary'
  /** Ask the model to return its thinking as well (for debug logs). */
  includeThoughts?: boolean
  /** JSON Schema the answer must follow. The reply is then JSON text and tools are not offered. */
  responseSchema?: Record<string, unknown>
  /** Overrides the client's default thinking level for this call. */
  thinkingLevel?: ThinkingLevel
  temperature?: number
}

/** The model's message as-is (keeps Gemini thought signatures), plus why it stopped when the provider says. */
export type LlmReply = Content & { finishReason?: string }

/** The answer text of a reply, without the model's thinking. */
export function replyText(reply: Content): string {
  return (reply.parts ?? []).filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim()
}

/** Side-channel hooks, kept out of the request so requests stay plain data. */
export interface LlmHooks {
  /** A transient failure is about to be retried. */
  onRetry?: () => void
}

/** The only thing the agent needs from a model. Implement this to use another provider or a mock. */
export interface LlmClient {
  generate(request: LlmRequest, hooks?: LlmHooks): Promise<LlmReply>
}

export type LlmErrorCode = 'rate_limited' | 'overloaded' | 'timeout' | 'network' | 'auth' | 'bad_request' | 'unknown'

/** A final (post-retry) model failure with a short stable code. */
export class LlmError extends Error {
  constructor(
    public readonly code: LlmErrorCode,
    public readonly status: number | undefined,
    message: string,
    public readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'LlmError'
  }
}

function errMessage(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, 300)
}

function errStatus(err: unknown): number | undefined {
  const e = err as { status?: unknown; code?: unknown } | null
  for (const v of [e?.status, e?.code]) {
    if (typeof v === 'number' && v >= 100 && v < 600) return v
  }
  const m = /\b(4\d\d|5\d\d)\b/.exec(err instanceof Error ? err.message : String(err))
  return m ? Number(m[1]) : undefined
}

/** Server-suggested wait (`retryDelay: "3s"` in the error body, or a Retry-After header), in ms. */
function serverRetryDelayMs(err: unknown): number | undefined {
  const text = err instanceof Error ? err.message : String(err)
  const m = /retryDelay"?\s*[:=]\s*"?(\d+(?:\.\d+)?)s/i.exec(text) ?? /retry[- ]after"?\s*[:=]?\s*"?(\d+(?:\.\d+)?)/i.exec(text)
  if (m) return Math.round(Number(m[1]) * 1000)
  const headers = (err as { headers?: { get?: (k: string) => string | null } } | null)?.headers
  const h = typeof headers?.get === 'function' ? headers.get('retry-after') : null
  return h && /^\d+(\.\d+)?$/.test(h) ? Math.round(Number(h) * 1000) : undefined
}

export function classifyLlmError(err: unknown): LlmError {
  if (err instanceof LlmError) return err
  const message = errMessage(err)
  const status = errStatus(err)
  const name = (err as { name?: string } | null)?.name ?? ''
  let code: LlmErrorCode = 'unknown'
  if (name === 'TimeoutError' || name === 'AbortError' || /timed? ?out|aborted|ETIMEDOUT/i.test(message)) code = 'timeout'
  else if (status === 429 || /RESOURCE_EXHAUSTED/i.test(message)) code = 'rate_limited'
  else if (status !== undefined && status >= 500) code = 'overloaded'
  else if (status === 401 || status === 403) code = 'auth'
  else if (status !== undefined && status >= 400 && status < 500) code = 'bad_request'
  else if (/fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket|network/i.test(message)) code = 'network'
  return new LlmError(code, status, message, serverRetryDelayMs(err))
}

const RETRYABLE: ReadonlySet<LlmErrorCode> = new Set(['rate_limited', 'overloaded', 'timeout', 'network'])
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504])

export function isRetryableLlmError(e: LlmError): boolean {
  if (e.status !== undefined) return RETRYABLE_STATUS.has(e.status) || e.code === 'timeout' || e.code === 'network'
  return RETRYABLE.has(e.code)
}

export interface RetryOptions {
  /** Extra attempts after the first one. Default 2. */
  maxRetries?: number
  /** Wait before retry n (index 0 = first retry). Default [1000, 3000]. */
  backoffMs?: number[]
  jitterMs?: number
  /** A server-suggested wait is honoured only when shorter than this. Default 10 s. */
  maxServerDelayMs?: number
  /** Injectable for tests (no real waits). */
  sleep?: (ms: number) => Promise<void>
  random?: () => number
  /** Called just before waiting to retry. Errors thrown by it are ignored. */
  onRetry?: () => void
}

/** Runs `fn` (a fresh attempt each call), retrying transient failures. Throws a classified LlmError. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const { maxRetries = 2, backoffMs = [1_000, 3_000], jitterMs = 300, maxServerDelayMs = 10_000 } = opts
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const random = opts.random ?? Math.random
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const e = classifyLlmError(err)
      if (attempt >= maxRetries || !isRetryableLlmError(e)) throw e
      const fallbackDelay = backoffMs[Math.min(attempt, backoffMs.length - 1)] ?? 1_000
      const delay = e.retryAfterMs !== undefined && e.retryAfterMs < maxServerDelayMs ? e.retryAfterMs : fallbackDelay
      try {
        opts.onRetry?.()
      } catch {
        /* progress only */
      }
      await sleep(delay + Math.floor(random() * jitterMs))
    }
  }
}

/** One-line description for logs and warnings: `llm:<code>: <status> <message>`. */
export function describeLlmError(err: unknown): string {
  const e = classifyLlmError(err)
  return `llm:${e.code}: ${e.status !== undefined ? `${e.status} ` : ''}${e.message}`
}

export interface GeminiOptions {
  apiKey: string
  model?: string
  /** Default thinking level; a request can override it. */
  thinkingLevel?: ThinkingLevel
  timeoutMs?: number
  retry?: Omit<RetryOptions, 'onRetry'>
}

export function geminiClient({ apiKey, model = 'gemini-3.5-flash-lite', thinkingLevel, timeoutMs = 30_000, retry }: GeminiOptions): LlmClient {
  if (!apiKey) throw new Error('Gemini API key is missing')
  const ai = new GoogleGenAI({ apiKey })
  return {
    async generate({ system, contents, tools, allowToolCalls, includeThoughts, responseSchema, thinkingLevel: level, temperature }, hooks) {
      const thinking = level ?? thinkingLevel
      const response = await withRetry(
        () => ai.models.generateContent({
          model,
          contents,
          config: {
            ...(system ? { systemInstruction: system } : {}),
            abortSignal: AbortSignal.timeout(timeoutMs),
            ...(temperature !== undefined ? { temperature } : {}),
            ...(thinking || includeThoughts ? { thinkingConfig: { thinkingLevel: thinking, includeThoughts } } : {}),
            ...(responseSchema ? { responseMimeType: 'application/json', responseJsonSchema: responseSchema } : {}),
            ...(tools.length && !responseSchema
              ? {
                  tools: [{ functionDeclarations: tools }],
                  toolConfig: { functionCallingConfig: { mode: allowToolCalls ? FunctionCallingConfigMode.AUTO : FunctionCallingConfigMode.NONE } }
                }
              : {})
          }
        }),
        { ...retry, onRetry: hooks?.onRetry }
      )
      const candidate = response.candidates?.[0]
      const finishReason = candidate?.finishReason ? String(candidate.finishReason) : undefined
      // An empty answer is returned as is; the agent reports it as status "empty".
      return { role: 'model', parts: candidate?.content?.parts ?? [], ...(finishReason ? { finishReason } : {}) }
    }
  }
}
