/**
 * Keeps every model call inside a size budget. Recent turns are replayed as real messages. Older ones are compressed
 * when the prompt grows past a threshold:
 *   T1  a model call judges the older turns: one record per turn, with a topic and a verdict per tool result.
 *       Useless results are dropped, partly useful ones keep an extract, useful ones stay in full. Facts go to memory.
 *   T2  T1, and every full result in the records becomes a pointer the model can open with read_tool_result
 *   T3  summary + records + older turns -> one new summary
 * It starts when a threshold is crossed, not while the prompt stays above it. If the prompt still does not fit, the
 * window guard shortens the largest pieces for that call. Records and summary are data: they go in the runtime block.
 */
import type { Content, Part } from '@google/genai'
import { z } from 'zod'
import type { ResultRecord, TurnRecord } from './compression-state.ts'
import { replyText, type LlmClient } from './llm.ts'
import type { SessionState } from './memory.ts'
import { messageKey, pagedKey, pointerPart, resultKey, shortText } from './paging.ts'
import { JUDGE, SUMMARIZE } from './prompts.ts'
import { LOAD_SKILL } from './skills.ts'
import type { StoredTurn } from './store.ts'

export interface CompressionOptions {
  /** Budget for one model call, in tokens (counted as 4 characters each). Set it to what you want to pay for, not to the model's limit. */
  contextTokens: number
  /** T1 when more than this many turns are replayed as messages, whatever their size. */
  maxTurns: number
  /** Most recent turns that stay real messages. Given up only when they alone fill the budget. */
  keepTurns: number
  /** Thresholds, as a part of the budget. */
  judgeAt: number
  pointersAt: number
  summarizeAt: number
}

export const defaultCompression: CompressionOptions = {
  contextTokens: 100_000, maxTurns: 15, keepTurns: 2, judgeAt: 0.5, pointersAt: 0.65, summarizeAt: 0.8
}

export type Operation = 'T1' | 'T2' | 'T3'

/** What the agent puts in the prompt for the older conversation. */
export interface HistoryView {
  /** Recent turns, untouched. */
  messages: Content[]
  /** Summary and records, as text for the runtime block. */
  prior: string
}

/** One model call as it would be sent. `keys` names the parts the guard may shorten. */
export interface Prompt {
  /** Characters outside `contents`: system instruction and tool declarations. */
  fixedChars: number
  contents: Content[]
}

const CHARS_PER_TOKEN = 4
const FILE_CHARS = 4_000 // a file counts as about 1000 tokens; its base64 length says nothing
const MIN_SHORTEN = 1_000

function partChars(part: Part): number {
  if (part.inlineData) return FILE_CHARS
  if (part.thought) return part.thoughtSignature?.length ?? 0
  if (part.text !== undefined) return part.text.length
  return JSON.stringify(part).length
}

export const promptChars = (p: Prompt) => p.fixedChars + p.contents.reduce((n, c) => n + (c.parts ?? []).reduce((m, part) => m + partChars(part), 0), 0)

/** Which operation to run, if any. Depends only on its arguments. */
export function decideOperation(
  prev: { prevFill: number; prevRawTurns: number }, fill: number, rawTurns: number, o: CompressionOptions
): { op: Operation; threshold?: number } | null {
  const crossed = (threshold: number) => prev.prevFill <= threshold && fill > threshold
  if (crossed(o.summarizeAt) || fill > 1) return { op: 'T3', threshold: o.summarizeAt }
  if (crossed(o.pointersAt)) return { op: 'T2', threshold: o.pointersAt }
  if (crossed(o.judgeAt)) return { op: 'T1', threshold: o.judgeAt }
  if (prev.prevRawTurns <= o.maxTurns && rawTurns > o.maxTurns) return { op: 'T1' }
  return null
}

interface TurnResult {
  key: string
  tool: string
  args: unknown
  /** As the model saw it: in full, or the first page. */
  text: string
  /** The full JSON, unless it was paged (then the store has it). */
  full?: string
  part: Part
}

/** Tool results of a stored turn, with the same numbering the loop used. */
function resultsOf(turn: StoredTurn): TurnResult[] {
  const calls: Array<{ id?: string; name?: string; args?: unknown }> = []
  const out: TurnResult[] = []
  let n = 0
  for (const part of turn.contents.flatMap((c) => c.parts ?? [])) {
    if (part.functionCall) calls.push(part.functionCall)
    const res = part.functionResponse
    if (!res) continue
    n++
    const i = calls.findIndex((c) => (res.id ? c.id === res.id : c.name === res.name))
    const args = i < 0 ? undefined : calls.splice(i, 1)[0]!.args
    if (res.name === LOAD_SKILL) continue // the active skills are in the system instruction
    const paged = pagedKey(res.response)
    const json = JSON.stringify(res.response ?? {})
    out.push({ key: paged ?? resultKey(turn.index, n), tool: res.name ?? '', args, text: json, ...(paged ? {} : { full: json }), part })
  }
  return out
}

const judgeSchema = z.object({
  turns: z.array(z.object({
    turn: z.number().int(),
    topic: z.string(),
    topicDescription: z.string().optional(),
    results: z.array(z.object({ key: z.string(), verdict: z.enum(['not_useful', 'partial', 'mostly']), extract: z.string().optional() })).default([]),
    facts: z.array(z.object({ key: z.string(), value: z.string() })).default([])
  }))
})
const judgeJsonSchema = (() => {
  const schema = z.toJSONSchema(judgeSchema, { target: 'draft-7', io: 'input' }) as Record<string, unknown>
  delete schema.$schema
  return schema
})()

const UNKNOWN_TOPIC = 'general'
const oneLine = (s: string, max: number) => s.replace(/["<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max)

export function createContextManager(input: {
  turns: StoredTurn[]
  state: SessionState
  llm: LlmClient
  options: CompressionOptions
  pageChars: number
  onCompress?: (op: Operation) => void
  onProblem?: (p: { kind: 'compression_failed' | 'judge_unusable'; error: unknown }) => void
}) {
  const { turns, state, llm, options, pageChars } = input
  const budget = Math.max(1, options.contextTokens * CHARS_PER_TOKEN)
  const compression = state.compression
  const byIndex = new Map(turns.map((t) => [t.index, t]))
  const results = new Map(turns.map((t) => [t.index, resultsOf(t)]))
  const keys = new Map<Part, string>()
  for (const t of turns) {
    for (const r of results.get(t.index)!) keys.set(r.part, r.key)
    for (const c of t.contents) for (const p of c.parts ?? []) if (p.text && !p.thought) keys.set(p, messageKey(t.index, c.role === 'user' ? 'user' : 'reply'))
  }
  let failed = false

  const rawTurns = () => turns.filter((t) => t.index >= compression.compressedThrough)

  /** A turn as text, for the prompt (with records) or as input for the judge and the summary (without). */
  const messageLines = (t: StoredTurn) => [
    `user: ${JSON.stringify(shortText(t.userText, messageKey(t.index, 'user'), pageChars))}`,
    `assistant: ${JSON.stringify(shortText(t.reply, messageKey(t.index, 'reply'), pageChars))}`
  ]
  const rawTurnText = (t: StoredTurn) => [
    `[turn ${t.index}]`, ...messageLines(t),
    ...results.get(t.index)!.map((r) => `tool result, key ${r.key}: ${r.tool}(${JSON.stringify(r.args ?? {})}) -> ${r.text}`)
  ].join('\n')

  const resultLine = (turn: number, r: ResultRecord, allowFull: boolean): string => {
    if (r.verdict === 'not_useful') return `tool result ${r.tool}: not useful (key ${r.key})`
    if (r.verdict === 'partial') return `tool result ${r.tool}, the useful part: ${r.extract} (full: key ${r.key})`
    const text = allowFull && !r.pointer ? results.get(turn)?.find((x) => x.key === r.key)?.text : undefined
    return text === undefined ? `tool result ${r.tool}: useful, open it with its key ${r.key}` : `tool result ${r.tool}, key ${r.key}: ${text}`
  }

  const renderRecords = (allowFull: boolean): string => {
    const topics = new Map<string, string[]>()
    for (const record of compression.records) {
      const turn = byIndex.get(record.turn)
      if (!turn) continue
      const block = [`[turn ${record.turn}]`, ...messageLines(turn), ...record.results.map((r) => resultLine(record.turn, r, allowFull))].join('\n')
      topics.set(record.topic, [...(topics.get(record.topic) ?? []), block])
    }
    return [...topics].map(([topic, blocks]) => `<topic label="${topic}">\n${blocks.join('\n')}\n</topic>`).join('\n\n')
  }

  const view = (): HistoryView => ({
    messages: rawTurns().flatMap((t) => t.contents),
    prior: [state.summary && `Summary:\n${state.summary}`, renderRecords(true)].filter(Boolean).join('\n\n')
  })

  async function judge(fold: StoredTurn[]) {
    const known = Object.entries(compression.topics).map(([label, about]) => `- ${label}: ${about}`).join('\n') || '(none)'
    const saved = Object.entries(state.memory).map(([k, v]) => `- ${k}: ${v}`).join('\n') || '(none)'
    // A model failure is thrown on: nothing is changed and the next message tries again.
    const reply = await llm.generate({
      purpose: 'judge', system: JUDGE, tools: [], allowToolCalls: false, responseSchema: judgeJsonSchema,
      contents: [{ role: 'user', parts: [{ text: `Known topics:\n${known}\n\nSaved facts:\n${saved}\n\nTurns:\n${fold.map(rawTurnText).join('\n\n')}` }] }]
    })
    let parsed: z.infer<typeof judgeSchema> = { turns: [] }
    try {
      parsed = judgeSchema.parse(JSON.parse(replyText(reply)))
    } catch (err) {
      console.warn('[harness] judge reply not usable, keeping all tool results:', err instanceof Error ? err.message.slice(0, 200) : err)
      input.onProblem?.({ kind: 'judge_unusable', error: err })
    }
    const judged = new Map(parsed.turns.map((t) => [t.turn, t]))
    for (const turn of fold) {
      const item = judged.get(turn.index)
      const topic = oneLine(item?.topic ?? '', 60) || UNKNOWN_TOPIC
      if (item && !Object.hasOwn(compression.topics, topic)) compression.topics[topic] = oneLine(item.topicDescription ?? '', 200) || '(no description)'
      const record: TurnRecord = {
        turn: turn.index,
        topic,
        // Anything the judge skipped or left half done counts as useful: better too much than lost.
        results: results.get(turn.index)!.map((r) => {
          const v = item?.results.find((x) => x.key === r.key)
          const base = { key: r.key, tool: r.tool }
          if (v?.verdict === 'partial' && v.extract?.trim()) return { ...base, verdict: 'partial', extract: v.extract.trim() }
          return { ...base, verdict: v?.verdict === 'not_useful' ? 'not_useful' : 'mostly' }
        })
      }
      compression.records.push(record)
      for (const f of item?.facts ?? []) if (f.key.trim() && f.value.trim()) state.memory[f.key.trim()] = f.value.trim()
    }
  }

  async function summarize(fold: StoredTurn[]) {
    const text = [renderRecords(false), ...fold.map(rawTurnText)].filter(Boolean).join('\n\n')
    const reply = await llm.generate({
      purpose: 'summary', system: SUMMARIZE, tools: [], allowToolCalls: false,
      contents: [{ role: 'user', parts: [{ text: `Previous summary:\n${state.summary || '(none)'}\n\nNewer turns:\n${text}` }] }]
    })
    const summary = replyText(reply)
    if (!summary) throw new Error('empty summary')
    state.summary = summary
    compression.records = []
    compression.topics = {}
  }

  /** Folds all but the `keep` newest turns. Returns false when there was nothing to do. */
  async function apply(op: Operation, keep: number): Promise<boolean> {
    const raw = rawTurns()
    const fold = raw.slice(0, Math.max(0, raw.length - keep))
    const through = fold.length ? fold.at(-1)!.index + 1 : compression.compressedThrough
    if (op === 'T3') {
      if (!fold.length && !compression.records.length) return false
      input.onCompress?.(op)
      await summarize(fold)
      state.summarizedThrough = through
    } else {
      const full = op === 'T2' ? compression.records.flatMap((r) => r.results).filter((r) => r.verdict === 'mostly' && !r.pointer) : []
      if (!fold.length && !full.length) return false
      input.onCompress?.(op)
      if (fold.length) await judge(fold)
      if (op === 'T2') for (const r of compression.records.flatMap((x) => x.results)) if (r.verdict === 'mostly') r.pointer = true
    }
    compression.compressedThrough = through
    return true
  }

  /** Last resort for one call: shorten the largest pieces until the prompt fits. Nothing stored changes. */
  function guard(prompt: Prompt, activeKeys: Map<Part, string>, protectedParts: Set<Part>): Prompt {
    let over = promptChars(prompt) - budget
    if (over <= 0) return prompt
    const candidates = prompt.contents.flatMap((c) => c.parts ?? []).flatMap((part) => {
      const key = keys.get(part) ?? activeKeys.get(part)
      return key && !protectedParts.has(part) && partChars(part) > MIN_SHORTEN ? [{ part, key, active: activeKeys.has(part) }] : []
    })
    // Older turns first, then this message; the largest first within each.
    candidates.sort((a, b) => Number(a.active) - Number(b.active) || partChars(b.part) - partChars(a.part))
    const replaced = new Map<Part, Part>()
    for (const { part, key } of candidates) {
      if (over <= 0) break
      const short = pointerPart(part, key)
      replaced.set(part, short)
      over -= partChars(part) - partChars(short)
    }
    if (over > 0) console.warn(`[harness] the prompt is still about ${Math.ceil(over / CHARS_PER_TOKEN)} tokens over its budget`)
    return { ...prompt, contents: prompt.contents.map((c) => ({ ...c, parts: c.parts?.map((p) => replaced.get(p) ?? p) })) }
  }

  return {
    /**
     * Builds the prompt for one call, compressing first when a threshold is crossed.
     * `activeKeys`: parts of the current message that may be shortened if nothing else helps. `protectedParts`: never.
     */
    async prepare(build: (view: HistoryView) => Prompt, activeKeys: Map<Part, string>, protectedParts: Set<Part>): Promise<{ prompt: Prompt; fill: number }> {
      const measure = () => promptChars(build(view())) / budget
      let fill = measure()
      let applied = false
      const decision = failed ? null : decideOperation(compression, fill, rawTurns().length, options)
      if (decision) {
        try {
          // The newest turns are given up only when folding the others does not bring the prompt under the threshold.
          for (const keep of decision.threshold === undefined ? [options.keepTurns] : [options.keepTurns, 0]) {
            if (await apply(decision.op, keep)) {
              applied = true
              fill = measure()
            }
            if (decision.threshold !== undefined && fill <= decision.threshold) break
          }
        } catch (err) {
          // Never fail the user's message over housekeeping: go on with what there is and try again with the next message.
          failed = true
          fill = measure()
          console.warn('[harness] compression failed:', err instanceof Error ? err.message : err)
          input.onProblem?.({ kind: 'compression_failed', error: err })
        }
      }
      // A crossing with nothing to fold yet (in the middle of the first message) is not used up: the next call sees it again.
      if (!failed && (applied || !decision)) {
        compression.prevFill = fill
        compression.prevRawTurns = rawTurns().length
      }
      const prompt = guard(build(view()), activeKeys, protectedParts)
      return { prompt, fill: promptChars(prompt) / budget }
    },
    /** Looks up a result or long message of a turn that is still loaded. */
    find(key: string): string | null {
      for (const t of turns) {
        if (key === messageKey(t.index, 'user')) return t.userText
        if (key === messageKey(t.index, 'reply')) return t.reply
        const r = results.get(t.index)!.find((x) => x.key === key)
        if (r) return r.full ?? null
      }
      return null
    }
  }
}
