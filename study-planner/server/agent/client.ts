import { GoogleGenAI, FunctionCallingConfigMode, type Content } from '@google/genai'
import { AGENT_MODEL, MODEL_TIMEOUT_MS, TEMPERATURE, THINKING_BUDGET } from './config'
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
  /** Omitted/empty on the forced final step. */
  functionDeclarations?: FunctionDeclarationLike[]
  /** JSON schema for the final answer (only used when no tools are declared). */
  responseJsonSchema?: Record<string, unknown>
}

export interface ModelTurn {
  text: string
  functionCalls: ModelFunctionCall[]
  /** The model's own content, appended to the conversation verbatim (keeps thought signatures). */
  content: Content
}

/** Minimal seam over Gemini so the loop is testable with a mock. */
export interface AgentModelClient {
  generate(request: ModelRequest): Promise<ModelTurn>
}

export function createGeminiClient(apiKey = process.env.GEMINI_API_KEY): AgentModelClient {
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set')
  const ai = new GoogleGenAI({ apiKey })
  return {
    async generate(req) {
      const hasTools = !!req.functionDeclarations?.length
      const response = await ai.models.generateContent({
        model: req.model || AGENT_MODEL,
        contents: req.contents,
        config: {
          systemInstruction: req.systemInstruction,
          temperature: TEMPERATURE,
          thinkingConfig: { thinkingBudget: THINKING_BUDGET },
          abortSignal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
          ...(hasTools
            ? {
                tools: [{ functionDeclarations: req.functionDeclarations }],
                toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.AUTO } }
              }
            : { responseMimeType: 'application/json', responseJsonSchema: req.responseJsonSchema })
        }
      })
      const parts = response.candidates?.[0]?.content?.parts ?? []
      const functionCalls = parts
        .filter((p) => p.functionCall)
        .map((p) => ({ id: p.functionCall!.id, name: p.functionCall!.name ?? '', args: p.functionCall!.args ?? {} }))
      const text = parts
        .filter((p) => typeof p.text === 'string' && !p.thought)
        .map((p) => p.text)
        .join('')
      return { text, functionCalls, content: { role: 'model', parts } }
    }
  }
}
