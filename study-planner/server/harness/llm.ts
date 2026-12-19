import { ApiError, FunctionCallingConfigMode, GoogleGenAI, type Content, type FunctionDeclaration, type ThinkingLevel } from '@google/genai'

/** The provider is out of quota for now. Show a "try again later" message; `retryAfterMs` is set when the provider says how long. */
export class RateLimitError extends Error {
  constructor(public readonly retryAfterMs: number | undefined, options?: ErrorOptions) {
    super(retryAfterMs ? `Rate limited, try again in ${Math.ceil(retryAfterMs / 1000)}s` : 'Rate limited, try again later', options)
    this.name = 'RateLimitError'
  }
}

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
}

/** The only thing the agent needs from a model. Implement this to use another provider or a mock. */
export interface LlmClient {
  /** Returns the model's message as-is, so Gemini thought signatures survive. */
  generate(request: LlmRequest): Promise<Content>
}

export interface GeminiOptions {
  apiKey: string
  model?: string
  thinkingLevel?: ThinkingLevel
  timeoutMs?: number
}

export function geminiClient({ apiKey, model = 'gemini-3.5-flash-lite', thinkingLevel, timeoutMs = 30_000 }: GeminiOptions): LlmClient {
  if (!apiKey) throw new Error('Gemini API key is missing')
  // The SDK retries 429 / 5xx with backoff by itself.
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: timeoutMs, retryOptions: { attempts: 3 } } })
  return {
    async generate({ system, contents, tools, allowToolCalls, includeThoughts, responseSchema }) {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: system,
          ...(thinkingLevel || includeThoughts ? { thinkingConfig: { thinkingLevel, includeThoughts } } : {}),
          ...(responseSchema ? { responseMimeType: 'application/json', responseJsonSchema: responseSchema } : {}),
          ...(tools.length && !responseSchema
            ? {
                tools: [{ functionDeclarations: tools }],
                toolConfig: { functionCallingConfig: { mode: allowToolCalls ? FunctionCallingConfigMode.AUTO : FunctionCallingConfigMode.NONE } }
              }
            : {})
        }
      }).catch((err: unknown) => {
        if (!(err instanceof ApiError) || err.status !== 429) throw err
        const seconds = /retryDelay"?\s*:\s*"?(\d+(?:\.\d+)?)s/.exec(err.message)?.[1]
        throw new RateLimitError(seconds ? Math.round(Number(seconds) * 1000) : undefined, { cause: err })
      })
      const candidate = response.candidates?.[0]
      const parts = candidate?.content?.parts
      if (!parts?.length) throw new Error(`Gemini returned no content (finishReason: ${candidate?.finishReason ?? 'none'})`)
      return { role: 'model', parts }
    }
  }
}
