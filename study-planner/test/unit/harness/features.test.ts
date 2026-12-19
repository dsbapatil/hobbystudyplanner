import { describe, expect, it } from 'vitest'
import type { Content } from '@google/genai'
import { z } from 'zod'
import { createAgent, defineTool, memoryStore, type AgentOptions, type LlmClient, type LlmRequest } from '../../../server/harness'

const say = (text: string): Content => ({ role: 'model', parts: [{ text }] })
const call = (name: string, args: Record<string, unknown>): Content => ({ role: 'model', parts: [{ functionCall: { name, args } }] })

function scripted(replies: Array<Content | Error>, options: Partial<AgentOptions> = {}) {
  const requests: LlmRequest[] = []
  const store = memoryStore()
  const llm: LlmClient = {
    async generate(req) {
      requests.push(structuredClone(req))
      const next = replies.shift()
      if (!next) throw new Error('mock ran out of replies')
      if (next instanceof Error) throw next
      return next
    }
  }
  return { requests, store, agent: createAgent({ llm, store, instructions: 'test', ...options }) }
}

const big = (text: string) => defineTool({ name: 'big', description: 'big', schema: z.object({}), run: () => text })

describe('paging', () => {
  const text = 'a'.repeat(150) + 'NEEDLE'

  it('sends the first page and lets the model read the rest', async () => {
    const { agent, requests } = scripted(
      [call('big', {}), call('read_tool_result', { key: 't0.s1.1', page: 2 }), say('found')],
      { tools: [big(text)], pageChars: 100 }
    )
    await agent.send({ message: 'go', profileId: 1 })
    const first = JSON.stringify(requests[1]!.contents.at(-1))
    expect(first).toContain('t0.s1.1')
    expect(first).not.toContain('NEEDLE')
    expect(JSON.stringify(requests[2]!.contents.at(-1))).toContain('NEEDLE')
  })

  it('keeps paged results readable in a later turn', async () => {
    const { agent, requests } = scripted(
      [call('big', {}), say('ok'), call('read_tool_result', { key: 't0.s1.1', page: 2 }), say('found')],
      { tools: [big(text)], pageChars: 100 }
    )
    const { sessionId } = await agent.send({ message: 'go', profileId: 1 })
    await agent.send({ message: 'and the end?', profileId: 1, sessionId })
    expect(JSON.stringify(requests[3]!.contents.at(-1))).toContain('NEEDLE')
  })
})

describe('compression', () => {
  it('replaces tool results of older turns with a pointer that can be read back', async () => {
    const { agent, requests } = scripted(
      [call('big', {}), say('one'), say('two'), call('read_tool_result', { key: 't0.r1' }), say('three')],
      { tools: [big('b'.repeat(2000))], compression: { maxChars: 3500, keepTurns: 1, maxTurns: 99 } }
    )
    const { sessionId } = await agent.send({ message: 'first', profileId: 1 })
    await agent.send({ message: 'second', profileId: 1, sessionId })
    await agent.send({ message: 'third', profileId: 1, sessionId })
    expect(JSON.stringify(requests[3]!.contents)).toContain('Older result removed')
    expect(JSON.stringify(requests[4]!.contents.at(-1))).toContain('bbbb')
  })

  it('folds old turns into a summary', async () => {
    const { agent, requests, store } = scripted(
      [say('one'), say('two'), say('three'), say('THE SUMMARY'), say('four')],
      { compression: { keepTurns: 1, maxTurns: 2 } }
    )
    const { sessionId } = await agent.send({ message: 'first', profileId: 1 })
    for (const message of ['second', 'third', 'fourth']) await agent.send({ message, profileId: 1, sessionId })
    expect(requests[3]!.purpose).toBe('summary')
    const json = JSON.stringify(requests[4]!.contents)
    expect(json).toContain('THE SUMMARY')
    expect(json).toContain('third')
    expect(json).not.toContain('"text":"first"')
    expect((await store.load(sessionId, 1))!.state.summarizedThrough).toBe(2)
    expect(await store.messages(sessionId, 1)).toHaveLength(4)
  })

  it('answers anyway when summarizing fails', async () => {
    const { agent, requests, store } = scripted(
      [say('one'), say('two'), say('three'), new Error('429'), say('four')],
      { compression: { keepTurns: 1, maxTurns: 2 } }
    )
    const { sessionId } = await agent.send({ message: 'first', profileId: 1 })
    await agent.send({ message: 'second', profileId: 1, sessionId })
    await agent.send({ message: 'third', profileId: 1, sessionId })
    expect((await agent.send({ message: 'fourth', profileId: 1, sessionId })).text).toBe('four')
    expect(JSON.stringify(requests[4]!.contents)).toContain('first')
    expect((await store.load(sessionId, 1))!.state.summarizedThrough).toBe(0)
  })
})

describe('skills', () => {
  const skills = ['a', 'b', 'c'].map((id) => ({ id, summary: `skill ${id}`, guidance: [`rules of ${id}`] }))

  it('lists skills, loads one and keeps it active in the next turn', async () => {
    const { agent, requests } = scripted([call('load_skill', { id: 'a' }), say('ok'), say('still')], { skills })
    const { sessionId } = await agent.send({ message: 'go', profileId: 1 })
    expect(JSON.stringify(requests[0]!.contents)).toContain('skill a')
    expect(JSON.stringify(requests[0]!.contents)).not.toContain('rules of a')
    await agent.send({ message: 'next', profileId: 1, sessionId })
    expect(requests[2]!.contents.at(-1)!.parts![0]!.text).toContain('rules of a')
  })

  it('keeps only the newest skills active', async () => {
    const { agent, store } = scripted([say('ok')], { skills, maxActiveSkills: 2 })
    const { sessionId } = await agent.send({ message: 'go', profileId: 1, activateSkills: ['a', 'b', 'c'] })
    expect((await store.load(sessionId, 1))!.state.activeSkills).toEqual(['b', 'c'])
  })
})

describe('debug logging', () => {
  const thinking: Content = { role: 'model', parts: [{ text: 'I should look it up', thought: true }, { functionCall: { name: 'big', args: {} } }] }

  it('stores nothing extra by default', async () => {
    const { agent, store, requests } = scripted([say('hi')])
    await agent.send({ message: 'hello', profileId: 1 })
    expect(store.logs).toEqual([])
    expect(requests[0]!.includeThoughts).toBeUndefined()
  })

  it('stores thinking, tool calls and results when on, but does not replay the thinking', async () => {
    const { agent, store, requests } = scripted([thinking, say('done'), say('again')], { tools: [big('result!')] })
    const { sessionId } = await agent.send({ message: 'go', profileId: 1, debug: true })
    expect(store.logs.map((l) => `${l.step}:${l.kind}`)).toEqual(['1:request', '1:response', '1:tool', '2:request', '2:response'])
    expect(JSON.stringify(store.logs[1]!.data)).toContain('I should look it up')
    expect(JSON.stringify(store.logs[2]!.data)).toContain('result!')
    await agent.send({ message: 'more', profileId: 1, sessionId })
    expect(JSON.stringify(requests[2]!.contents)).not.toContain('I should look it up')
  })
})

describe('sessions', () => {
  it('lists, shows and deletes only your own chats', async () => {
    const { agent, store } = scripted([say('hello!')])
    const { sessionId } = await agent.send({ message: 'hi there', profileId: 1, finalize: (t) => `shown: ${t}` })
    expect((await store.list(1)).map((s) => s.title)).toEqual(['hi there'])
    expect(await store.messages(sessionId, 1)).toEqual([{ userText: 'hi there', reply: 'shown: hello!' }])
    expect(await store.messages(sessionId, 2)).toBeNull()
    expect(await store.remove(sessionId, 2)).toBe(false)
    expect(await store.remove(sessionId, 1)).toBe(true)
    expect(await store.list(1)).toEqual([])
  })
})

describe('pass 1: status, events, history, onToolResult', () => {
  const reply = (text: string) => ({ role: 'model' as const, parts: [{ text }] })

  it('returns busy / unavailable instead of throwing, and saves nothing', async () => {
    const store = memoryStore()
    const mk = (err: Error) => createAgent({ llm: { generate: async () => { throw err } }, store, instructions: 'x' })
    const busy = await mk(Object.assign(new Error('quota'), { status: 429 })).send({ message: 'hi', profileId: 1 })
    const down = await mk(new Error('boom')).send({ message: 'hi', profileId: 1 })
    expect([busy.status, down.status]).toEqual(['busy', 'unavailable'])
    expect(busy.error?.code).toBe('rate_limited')
    expect(await store.list(1)).toEqual([])
  })

  it('emits events, reports tool results and seeds history without storing it', async () => {
    const turns = [
      { role: 'model' as const, parts: [{ functionCall: { name: 'ping', args: {} } }] },
      reply('done')
    ]
    const seen: unknown[] = []
    const events: string[] = []
    const store = memoryStore()
    const contentsSeen: string[] = []
    const ping = defineTool({ name: 'ping', description: 'p', schema: z.object({}), run: () => ({ ok: true }) })
    const agent = createAgent({
      llm: { generate: async (r) => { contentsSeen.push(JSON.stringify(r.contents)); return turns.shift()! } },
      store, instructions: 'x', tools: [ping]
    })
    const r = await agent.send({
      message: 'hi', profileId: 1, history: [{ role: 'user', text: 'earlier' }, { role: 'assistant', text: 'reply' }],
      onEvent: (e) => events.push(e.kind), onToolResult: (c) => seen.push([c.name, c.ok])
    })
    expect(r.status).toBe('ok')
    expect(events).toEqual(['thinking', 'tool', 'thinking'])
    expect(seen).toEqual([['ping', true]])
    expect(contentsSeen[0]).toContain('earlier')
    expect(await store.list(1)).toEqual([])
  })
})

describe('pass 2: cacheable, maxCallsPerStep, stepOptions, reviewAnswer', () => {
  it('caches reads, limits calls per step, sets per-step options and lets the answer be reviewed', async () => {
    let runs = 0
    const read = defineTool({ name: 'read', description: 'r', schema: z.object({}), cacheable: true, run: () => { runs++; return { ok: true } } })
    const two = { role: 'model' as const, parts: [{ functionCall: { name: 'read', args: {} } }, { functionCall: { name: 'read', args: { again: 1 } } }] }
    const { agent, requests } = scripted([two, say('I did it!'), say('I can do it.')], {
      tools: [read],
      maxCallsPerStep: 1,
      stepOptions: ({ step }) => (step === 2 ? { thinkingLevel: 'LOW' as never } : {}),
      reviewAnswer: ({ text }) => (text.includes('did') ? { retry: 'Say it as an offer.' } : undefined)
    })
    const r = await agent.send({ message: 'hi', profileId: 1 })
    expect(runs).toBe(1) // the second call is refused before it runs
    expect(r.toolCalls.map((c) => c.ok)).toEqual([true, false]) // the second call in the step is refused
    expect(r.text).toBe('I can do it.')
    expect(requests[1]!.thinkingLevel).toBe('LOW')
    expect(requests[2]!.allowToolCalls).toBe(false)
  })
})
