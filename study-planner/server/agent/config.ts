// Agent configuration. Change the model here only.

/**
 * Fast, low-cost Flash Lite model with function calling.
 * Updated from gemini-2.5-flash, which is no longer available to new API keys.
 */
export const AGENT_MODEL = 'gemini-3.5-flash-lite'

/** Max model calls per user message. The last step has tools disabled and forces the final JSON answer. */
export const MAX_STEPS = 7

/** Skills active at the same time in one chat: all of them. Fewer would drop the agenda skill, and its tools, halfway. */
export const MAX_ACTIVE_SKILLS = 5

/** Max chat messages taken from the caller (older ones are dropped). */
export const MAX_HISTORY_MESSAGES = 6

/** Max characters kept per history message / the user message (guards against huge pastes). */
export const MAX_MESSAGE_CHARS = 4000

/** Max function calls executed from a single model step. */
export const MAX_CALLS_PER_STEP = 6

/** Per Gemini call timeout. */
export const MODEL_TIMEOUT_MS = 30_000

/** Extra attempts after the first one for transient Gemini failures (429/5xx/network/timeout). */
export const MODEL_MAX_RETRIES = 2

/** Backoff before retry n (index 0 = first retry), plus up to MODEL_RETRY_JITTER_MS of random jitter. */
export const MODEL_RETRY_BACKOFF_MS = [1_000, 3_000]
export const MODEL_RETRY_JITTER_MS = 300

/** A server-provided retryDelay / Retry-After is honoured only when at most this long. */
export const MODEL_MAX_SERVER_RETRY_DELAY_MS = 10_000

// Gemini 3: `thinkingLevel` replaces the older numeric `thinkingBudget` (never send both).
// Temperature is deliberately NOT set: Google recommends the Gemini 3 default (1.0);
// lowering it can cause looping or degraded reasoning.
import { ThinkingLevel } from '@google/genai'

/** Default thinking level for ordinary tool-calling turns: keeps latency and cost low. */
export const THINKING_LEVEL = ThinkingLevel.LOW

/** Higher thinking level for turns where planning matters (e.g. planning an exam). */
export const PLANNING_THINKING_LEVEL = ThinkingLevel.MEDIUM
