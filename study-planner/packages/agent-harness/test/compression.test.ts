import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Content } from '@google/genai'
import { z } from 'zod'
import { createAgent, defaultCompression, defineTool, memoryStore, normalizeState, type AgentEvent, type AgentOptions, type LlmClient, type LlmRequest, type Problem } from '../src/index.ts'
import { decideOperation } from '../src/compression.ts'

const say = (text: string): Content => ({ role: 'model', parts: [{ text }] })
const call = (name: string, args: Record<string, unknown> = {}): Content => ({ role: 'model', parts: [{ functionCall: { name, args } }] })
const json = (v: unknown) => JSON.stringify(v)

/** Conversation calls take from `replies`; the judge and the summary have their own answers. */
function setup(replies: Content[], options: Partial<AgentOptions> = {}, housekeeping: { judge?: () => Content; summary?: () => Content } = {}) {
  const requests: LlmRequest[] = []
  const judged: string[] = []
  const summarized: string[] = []
  const store = memoryStore()
  const llm: LlmClient = {
    async generate(req) {
      const text = String(req.contents[0]!.parts![0]!.text)
      if (req.purpose === 'judge') return judged.push(text), (housekeeping.judge ?? (() => say('{"turns":[]}')))()
      if (req.purpose === 'summary') return summarized.push(text), (housekeeping.summary ?? (() => say('THE SUMMARY')))()
      requests.push(structuredClone(req))
      const next = replies.shift()
      if (!next) throw new Error('mock ran out of replies')
      return next
    }
  }
  const agent = createAgent({ llm, store, instructions: 'test', workspace: false, ...options })
  let sessionId: string | undefined
  const send = async (message: string, onEvent?: (e: AgentEvent) => void, onProblem?: (p: Problem) => void) => {
    const r = await agent.send({ message, profileId: 1, sessionId, onEvent, onProblem })
    sessionId = r.sessionId
    return r
  }
  return { requests, judged, summarized, store, send, state: async () => (await store.load(sessionId!, 1))!.state }
}
const tool = (name: string, text: string) => defineTool({ name, description: name, schema: z.object({}), run: () => text })
const runtimeOf = (r: LlmRequest) => r.contents.flatMap((c) => c.parts ?? []).map((p) => p.text ?? '').find((t) => t.startsWith('<runtime>'))!

afterEach(() => vi.restoreAllMocks())

describe('deciding what to do', () => {
  const o = { ...defaultCompression, maxTurns: 3 }
  const at = (prevFill: number, fill: number, prevRawTurns = 0, raw = 0) => decideOperation({ prevFill, prevRawTurns }, fill, raw, o)?.op

  it('picks the operation of the highest threshold that was crossed', () => {
    expect([at(0, 0.4), at(0, 0.55), at(0, 0.7), at(0, 0.9)]).toEqual([undefined, 'T1', 'T2', 'T3'])
  })
  it('does nothing while the prompt stays above a threshold, but always acts when it is over the budget', () => {
    expect([at(0.55, 0.6), at(0.85, 0.95), at(0.85, 1.1)]).toEqual([undefined, undefined, 'T3'])
  })
  it('the number of turns starts T1 only', () => {
    expect([at(0, 0.1, 3, 4), at(0, 0.1, 4, 5)]).toEqual(['T1', undefined])
  })
})

describe('T1: judged records', () => {
  const verdicts = {
    turns: [
      { turn: 0, topic: 'weather', topicDescription: 'Weather questions', results: [{ key: 't0.r1', verdict: 'not_useful' }], facts: [{ key: 'city', value: 'Utrecht' }] },
      { turn: 1, topic: 'travel', results: [{ key: 't1.r1', verdict: 'partial', extract: 'train at 9:05' }] },
      { turn: 2, topic: 'weather', results: [{ key: 't2.r1', verdict: 'mostly' }] }
    ]
  }
  const run = async (judge: () => Content) => {
    const s = setup(
      [call('a'), say('one'), call('b'), say('two'), call('c'), say('three'), say('four'), say('five')],
      { tools: [tool('a', 'AAAA'), tool('b', 'BBBB'), tool('c', 'CCCC')], compression: { keepTurns: 1, maxTurns: 3 } }, { judge }
    )
    for (const m of ['first', 'second', 'third', 'fourth']) await s.send(m)
    return { ...s, last: await s.send('fifth') }
  }

  it('drops, extracts or keeps each tool result, groups turns by topic and saves facts', async () => {
    const s = await run(() => say(json(verdicts)))
    expect(s.judged).toHaveLength(1)
    expect(s.last.context.compressed).toEqual(['T1'])
    const prior = runtimeOf(s.requests.at(-1)!)
    expect(prior).not.toContain('AAAA')
    expect(prior).not.toContain('BBBB')
    expect(prior).toContain('train at 9:05')
    expect(prior).toContain('CCCC')
    expect(prior.match(/<topic label="weather">/g)).toHaveLength(1)
    expect(prior.indexOf('"third"')).toBeLessThan(prior.indexOf('<topic label="travel">')) // same topic, one group
    expect(prior).toContain('- city: Utrecht')
    // The newest turn is still a real message, and records are never in the system instruction.
    expect(json(s.requests.at(-1)!.contents[0])).toContain('"text":"fourth"')
    expect(s.requests.at(-1)!.system).not.toContain('CCCC')
    expect((await s.state()).compression.compressedThrough).toBe(3)
  })

  it('keeps everything when the judge answers nonsense', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const prior = runtimeOf((await run(() => say('sorry?'))).requests.at(-1)!)
    for (const text of ['AAAA', 'BBBB', 'CCCC', '<topic label="general">']) expect(prior).toContain(text)
  })

  it('answers anyway when the judge fails, and tries again with the next message', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let fail = true
    const s = setup([1, 2, 3, 4, 5].map((n) => say(`answer ${n}`)), { compression: { keepTurns: 1, maxTurns: 2 } }, {
      judge: () => { if (fail) throw new Error('429 quota'); return say('{"turns":[]}') }
    })
    for (const m of ['first', 'second', 'third']) await s.send(m)
    const problems: Problem[] = []
    // A logger that breaks must not break the answer either.
    const onProblem = (p: Problem) => { problems.push(p); throw new Error('logger down') }
    expect(await s.send('fourth', undefined, onProblem)).toMatchObject({ status: 'ok', text: 'answer 4' })
    expect(problems.map((p) => p.kind)).toEqual(['compression_failed'])
    expect(String(problems[0]!.error)).toContain('429 quota')
    expect(json(s.requests[3]!.contents)).toContain('"text":"first"')
    expect((await s.state()).compression.compressedThrough).toBe(0)
    fail = false
    await s.send('fifth')
    expect((await s.state()).compression.compressedThrough).toBe(3)
  })
})

describe('T2 and T3', () => {
  const big = tool('big', 'b'.repeat(4000))

  it('T2 turns useful results into pointers that can still be opened', async () => {
    const s = setup([call('big'), say('one'), say('two'), call('read_tool_result', { key: 't0.r1' }), say('three')], {
      tools: [big], compression: { contextTokens: 2_000, keepTurns: 1, judgeAt: 0.5, pointersAt: 0.6, summarizeAt: 0.95 }
    })
    await s.send('first')
    await s.send('second')
    const r = await s.send('third')
    expect([...(await s.state()).compression.records].flatMap((x) => x.results)[0]).toMatchObject({ key: 't0.r1', verdict: 'mostly', pointer: true })
    expect(json(s.requests.at(-1)!.contents.at(-1))).toContain('bbbb')
    expect(r.text).toBe('three')
  })

  it('T3 folds everything into one summary; its results stay readable from the store', async () => {
    const events: string[] = []
    const s = setup([call('big'), say('one'), say('two'), call('read_tool_result', { key: 't0.r1' }), say('three')], {
      tools: [big], compression: { contextTokens: 2_000, keepTurns: 1, judgeAt: 0.4, pointersAt: 0.5, summarizeAt: 0.6 }
    })
    await s.send('first')
    await s.send('second', (e) => events.push(e.kind))
    const state = await s.state()
    expect(s.summarized[0]).toContain('t0.r1')
    expect(events).toContain('compressing')
    expect(state).toMatchObject({ summary: 'THE SUMMARY', summarizedThrough: 1, compression: { records: [], compressedThrough: 1 } })
    await s.send('third')
    expect(runtimeOf(s.requests.at(-1)!)).toContain('THE SUMMARY')
    expect(json(s.requests.at(-1)!.contents.at(-1))).toContain('bbbb')
  })
})

describe('window guard', () => {
  it('shortens a huge message for the call, keeps it readable, and stores it whole', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const long = `START ${'m'.repeat(20_000)} END`
    const s = setup([call('read_tool_result', { key: 't0.user', page: 3 }), say('ok')], { compression: { contextTokens: 2_500 } })
    await s.send(long)
    expect(json(s.requests[0]!.contents).length).toBeLessThan(10_000)
    expect(json(s.requests[0]!.contents)).toContain('t0.user')
    expect(json(s.requests[1]!.contents.at(-1))).toContain('END')
    expect((await s.store.messages((await s.store.list(1))[0]!.id, 1))![0]!.userText).toBe(long)
  })

  it('shortens older tool results of the running message, never the newest ones', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = setup([call('a'), call('b'), say('ok')], { tools: [tool('a', 'A'.repeat(6000)), tool('b', 'B'.repeat(6000))], compression: { contextTokens: 2_800 } })
    await s.send('go')
    const last = json(s.requests[2]!.contents)
    expect(last).toContain('t0.r1')
    expect(last).not.toContain('AAAA')
    expect(last).toContain('BBBB')
  })
})

describe('stored state of older versions', () => {
  it('reads a text plan and a state without compression', () => {
    const s = normalizeState({ memory: { a: 'b' }, plan: 'revise', summary: 'old', summarizedThrough: 4, activeSkills: [] })
    expect(s.plan).toEqual([{ title: 'revise', status: 'planned' }])
    expect(s.compression.compressedThrough).toBe(4)
    expect(normalizeState({ plan: '' }).plan).toEqual([])
  })
})
