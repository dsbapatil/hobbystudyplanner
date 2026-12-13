// Agent configuration. Change the model here only.

/**
 * Fast, low-cost Flash Lite model with function calling.
 * Updated from gemini-2.5-flash, which is no longer available to new API keys.
 */
export const AGENT_MODEL = 'gemini-3.5-flash-lite'

/** Max model calls per user message. The last step has tools disabled and forces the final JSON answer. */
export const MAX_STEPS = 4

/** Max chat messages taken from the caller (older ones are dropped). */
export const MAX_HISTORY_MESSAGES = 6

/** Max characters kept per history message / the user message (guards against huge pastes). */
export const MAX_MESSAGE_CHARS = 4000

/** Max function calls executed from a single model step. */
export const MAX_CALLS_PER_STEP = 6

/** Per Gemini call timeout. */
export const MODEL_TIMEOUT_MS = 30_000

/** Small thinking budget keeps latency and cost low; function calling stays reliable. */
export const THINKING_BUDGET = 512

export const TEMPERATURE = 0.4
