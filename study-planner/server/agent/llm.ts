import { geminiClient, type LlmClient } from '../harness'
import { AGENT_MODEL, MODEL_MAX_RETRIES, MODEL_MAX_SERVER_RETRY_DELAY_MS, MODEL_RETRY_BACKOFF_MS, MODEL_RETRY_JITTER_MS, MODEL_TIMEOUT_MS, THINKING_LEVEL } from './config'

/** The Gemini client with this app's model, timeout and retry settings. Used by Levi and the note helper. */
export function createLlm(apiKey = process.env.GEMINI_API_KEY, maxRetries = MODEL_MAX_RETRIES): LlmClient {
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set')
  return geminiClient({
    apiKey,
    model: AGENT_MODEL,
    thinkingLevel: THINKING_LEVEL,
    timeoutMs: MODEL_TIMEOUT_MS,
    retry: { maxRetries, backoffMs: MODEL_RETRY_BACKOFF_MS, jitterMs: MODEL_RETRY_JITTER_MS, maxServerDelayMs: MODEL_MAX_SERVER_RETRY_DELAY_MS }
  })
}
