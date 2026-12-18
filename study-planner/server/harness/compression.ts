/**
 * Keeps the conversation inside a size budget, in two levels:
 *   1. older turns keep their text, but their tool results become a pointer (no model call)
 *   2. if that is not enough, the oldest turns are folded into a running summary (one model call)
 * The most recent turns are always replayed untouched.
 */
import type { Content } from '@google/genai'
import type { LlmClient } from './llm'
import type { SessionState } from './memory'
import { READ_TOOL_RESULT } from './paging'
import type { StoredTurn } from './store'

export interface CompressionOptions {
  /** Target size of the replayed history, in characters (roughly 4 per token). */
  maxChars: number
  /** Fold older turns into the summary once more than this many are replayed. */
  maxTurns: number
  /** Most recent turns that are never shortened or summarized. */
  keepTurns: number
}

export const defaultCompression: CompressionOptions = { maxChars: 60_000, maxTurns: 12, keepTurns: 3 }

export interface History {
  contents: Content[]
  /** Tool results that were replaced by a pointer, by key. */
  removed: Map<string, string>
}

const size = (contents: Content[]) => JSON.stringify(contents).length

/** Builds the history to replay. May advance `state.summary` / `state.summarizedThrough`. */
export async function buildHistory(turns: StoredTurn[], state: SessionState, llm: LlmClient, opts: CompressionOptions): Promise<History> {
  const render = (list: StoredTurn[]): History => {
    const removed = new Map<string, string>()
    const shorten = size(list.flatMap((t) => t.contents)) > opts.maxChars / 2
    const contents = list.flatMap((turn, i) => {
      if (!shorten || i >= list.length - opts.keepTurns) return turn.contents
      let n = 0
      return turn.contents.map((content) => ({
        ...content,
        parts: content.parts?.map((part) => {
          const res = part.functionResponse
          if (!res) return part
          const json = JSON.stringify(res.response ?? {})
          if (json.length < 300) return part
          const key = `t${turn.index}.r${++n}`
          removed.set(key, json)
          return { ...part, functionResponse: { ...res, response: { removed: `Older result removed to save space. ${READ_TOOL_RESULT}(key: "${key}") shows it.` } } }
        })
      }))
    })
    return { contents, removed }
  }

  let history = render(turns)
  const foldable = turns.length - opts.keepTurns
  if (foldable > 0 && (turns.length > opts.maxTurns || size(history.contents) > opts.maxChars)) {
    const old = turns.slice(0, foldable)
    try {
      state.summary = await summarize(llm, state.summary, old)
      state.summarizedThrough = old.at(-1)!.index + 1
      history = render(turns.slice(foldable))
    } catch (err) {
      // Never fail the user's message over housekeeping: replay as is and try again next turn.
      console.warn('[harness] summarizing failed:', err instanceof Error ? err.message : err)
    }
  }
  return history
}

async function summarize(llm: LlmClient, previous: string, turns: StoredTurn[]): Promise<string> {
  const transcript = turns.map((t) => `User: ${t.userText}\nAssistant: ${t.reply}`).join('\n\n')
  const reply = await llm.generate({
    purpose: 'summary',
    system:
      'You maintain the running summary of a chat between a user and an assistant. Merge the previous summary and the new messages into one summary of at most 250 words. Keep facts, names, dates, ids, decisions, open questions and what was proposed but not yet confirmed. Reply with the summary only.',
    contents: [{ role: 'user', parts: [{ text: `Previous summary:\n${previous || '(none)'}\n\nNew messages:\n${transcript}` }] }],
    tools: [],
    allowToolCalls: false
  })
  const text = (reply.parts ?? []).filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim()
  if (!text) throw new Error('empty summary')
  return text
}
