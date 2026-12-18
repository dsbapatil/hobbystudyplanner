import { GoogleGenAI, FunctionCallingConfigMode, type Content, type ThinkingLevel } from '@google/genai'
import {
  AGENT_MODEL,
  MODEL_MAX_RETRIES,
  MODEL_MAX_SERVER_RETRY_DELAY_MS,
  MODEL_RETRY_BACKOFF_MS,
  MODEL_RETRY_JITTER_MS,
  MODEL_TIMEOUT_MS,
  THINKING_LEVEL
} from './config'
import type { FunctionDeclarationLike } from './tools'

export interface ModelFunctionCall {
  id?: string
  name: string
  args: unknown
}

export interface ModelRequest {
  model: string
  systemInstruction: string
  contents: Content[]
  /** Omitted/empty on the forced final step so Gemini answers in plain text. */
  functionDeclarations?: FunctionDeclarationLike[]
  /** Forced final step: keep the declarations (history holds functionCall parts) but forbid new calls (mode NONE). */
  forbidToolCalls?: boolean
  /** Defaults to THINKING_LEVEL. */
  thinkingLevel?: ThinkingLevel
  /** Also return the model's thinking (debug logs). */
  includeThoughts?: boolean
}

/** Side-channel hooks (kept out of ModelRequest so requests stay plain, cloneable data). */
export interface ModelHooks {
  /** Called when a transient failure is about to be retried. */
  onRetry?: () => void
}

export interface ModelTurn {
  text: string
  functionCalls: ModelFunctionCall[]
  /** The model's own content, appended to the conversation verbatim (keeps thought signatures). */
  content: Content
  /** Candidate finishReason (e.g. STOP, MAX_TOKENS, SAFETY), when the provider reported one. */
  finishReason?: string
}

/** Minimal seam over Gemini so the loop is testable with a mock. */
export interface AgentModelClient {
  generate(request: ModelRequest, hooks?: ModelHooks): Promise<ModelTurn>
}

export type GeminiErrorCode = 'rate_limited' | 'overloaded' | 'timeout' | 'network' | 'auth' | 'bad_request' | 'unknown'

/** Final (post-retry) Gemini failure with a short stable code. Never contains user text beyond the provider message. */
export class GeminiError extends Error {
  constructor(
    public readonly code: GeminiErrorCode,
    public readonly status: number | undefined,
    message: string,
    public readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'GeminiError'
  }
}

function errMessage(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err)
  return m.replace(/\s+/g, ' ').slice(0, 300)
}

function errStatus(err: unknown): number | undefined {
  const e = err as { status?: unknown; code?: unknown } | null
  for (const v of [e?.status, e?.code]) {
    if (typeof v === 'number' && v >= 100 && v < 600) return v
  }
  const m = /\b(4\d\d|5\d\d)\b/.exec(err instanceof Error ? err.message : String(err))
  return m ? Number(m[1]) : undefined
}

/** Server-suggested wait (JSON `retryDelay: "3s"` in the error body, or a Retry-After header), in ms. */
function serverRetryDelayMs(err: unknown): number | undefined {
  const text = err instanceof Error ? err.message : String(err)
  const m = /retryDelay"?\s*[:=]\s*"?(\d+(?:\.\d+)?)s/i.exec(text) ?? /retry[- ]after"?\s*[:=]?\s*"?(\d+(?:\.\d+)?)/i.exec(text)
  if (m) return Math.round(Number(m[1]) * 1000)
  const headers = (err as { headers?: { get?: (k: string) => string | null } } | null)?.headers
  const h = typeof headers?.get === 'function' ? headers.get('retry-after') : null
  return h && /^\d+(\.\d+)?$/.test(h) ? Math.round(Number(h) * 1000) : undefined
}

export function classifyGeminiError(err: unknown): GeminiError {
  if (err instanceof GeminiError) return err
  const message = errMessage(err)
  const status = errStatus(err)
  const name = (err as { name?: string } | null)?.name ?? ''
  const retryAfterMs = serverRetryDelayMs(err)
  let code: GeminiErrorCode = 'unknown'
  if (name === 'TimeoutError' || name === 'AbortError' || /timed? ?out|aborted|ETIMEDOUT/i.test(message)) code = 'timeout'
  else if (status === 429 || /RESOURCE_EXHAUSTED/i.test(message)) code = 'rate_limited'
  else if (status !== undefined && status >= 500) code = 'overloaded'
  else if (status === 401 || status === 403) code = 'auth'
  else if (status !== undefined && status >= 400 && status < 500) code = 'bad_request'
  else if (/fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket|network/i.test(message)) code = 'network'
  return new GeminiError(code, status, message, retryAfterMs)
}

const RETRYABLE: ReadonlySet<GeminiErrorCode> = new Set(['rate_limited', 'overloaded', 'timeout', 'network'])
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504])

export function isRetryableGeminiError(e: GeminiError): boolean {
  if (e.status !== undefined) return RETRYABLE_STATUS.has(e.status) || (e.code === 'timeout' || e.code === 'network')
  return RETRYABLE.has(e.code)
}

export interface RetryOptions {
  maxRetries?: number
  backoffMs?: number[]
  jitterMs?: number
  /** Injectable for tests (no real waits). */
  sleep?: (ms: number) => Promise<void>
  random?: () => number
  /** Called just before waiting to retry a transient failure. Must not throw (errors are swallowed). */
  onRetry?: () => void
}

/** Runs `fn` (fresh attempt each call), retrying transient failures. Throws a classified GeminiError. */
export async function withGeminiRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const maxRetries = opts.maxRetries ?? MODEL_MAX_RETRIES
  const backoff = opts.backoffMs ?? MODEL_RETRY_BACKOFF_MS
  const jitter = opts.jitterMs ?? MODEL_RETRY_JITTER_MS
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const random = opts.random ?? Math.random
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const e = classifyGeminiError(err)
      if (attempt >= maxRetries || !isRetryableGeminiError(e)) throw e
      const fallbackDelay = backoff[Math.min(attempt, backoff.length - 1)] ?? 1_000
      const delay =
        e.retryAfterMs !== undefined && e.retryAfterMs < MODEL_MAX_SERVER_RETRY_DELAY_MS ? e.retryAfterMs : fallbackDelay
      try {
        opts.onRetry?.()
      } catch {
        /* progress only */
      }
      await sleep(delay + Math.floor(random() * jitter))
    }
  }
}

/** Short one-line description for warnings/logs: `gemini:<code>: <message>`. */
export function describeGeminiError(err: unknown): string {
  const e = classifyGeminiError(err)
  return `gemini:${e.code}: ${e.status !== undefined ? `${e.status} ` : ''}${e.message}`
}

export function createGeminiClient(apiKey = process.env.GEMINI_API_KEY): AgentModelClient {
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set')
  const ai = new GoogleGenAI({ apiKey })
  return {
    async generate(req, hooks) {
      const hasTools = !!req.functionDeclarations?.length
      const response = await withGeminiRetry(() => ai.models.generateContent({
        model: req.model || AGENT_MODEL,
        contents: req.contents,
        config: {
          systemInstruction: req.systemInstruction,
          thinkingConfig: { thinkingLevel: req.thinkingLevel ?? THINKING_LEVEL, ...(req.includeThoughts ? { includeThoughts: true } : {}) },
          abortSignal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
          ...(hasTools
            ? {
                tools: [{ functionDeclarations: req.functionDeclarations }],
                toolConfig: { functionCallingConfig: { mode: req.forbidToolCalls ? FunctionCallingConfigMode.NONE : FunctionCallingConfigMode.AUTO } }
              }
            : {})
        }
      }), { onRetry: hooks?.onRetry })
      const candidate = response.candidates?.[0]
      const finishReason = candidate?.finishReason ? String(candidate.finishReason) : undefined
      const parts = candidate?.content?.parts ?? []
      const functionCalls = parts
        .filter((p) => p.functionCall)
        .map((p) => ({ id: p.functionCall!.id, name: p.functionCall!.name ?? '', args: p.functionCall!.args ?? {} }))
      const text = parts
        .filter((p) => typeof p.text === 'string' && !p.thought)
        .map((p) => p.text)
        .join('')
      return { text, functionCalls, content: { role: 'model', parts }, ...(finishReason ? { finishReason } : {}) }
    }
  }
}
