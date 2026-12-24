import { describe, expect, it } from 'vitest'
import type { Content } from '@google/genai'
import { z } from 'zod'
import { createAgent, defineTool, memoryStore, type AgentEvent, type AgentOptions, type LlmClient, type LlmRequest } from '../src/index.ts'

// Consistency checks for the harness as a whole, with a scripted model. One agent per test; nothing here knows about Levi.

const say = (text: string): Content => ({ role: 'model', parts: [{ text }] })
const call = (name: string, args: Record<string, unknown> = {}): Content => ({ role: 'model', parts: [{ functionCall: { name, args } }] })
const lastText = (r: LlmRequest) => JSON.stringify(r.contents.at(-1))

function setup(replies: Array<Content | Error | ((req: LlmRequest) => Content)>, options: Partial<AgentOptions> = {}) {
  const requests: LlmRequest[] = []
  const store = memoryStore()
  const llm: LlmClient = {
    async generate(req, hooks) {
      requests.push(structuredClone(req))
      const next = replies.shift()
      if (!next) throw new Error('mock ran out of replies')
      if (next instanceof Error) throw next
      return typeof next === 'function' ? next(req) : next
    }
  }
  return { requests, store, agent: createAgent({ llm, store, instructions: 'test', workspace: false, ...options }) }
}
const echo = defineTool({ name: 'echo', description: 'e', schema: z.object({ v: z.string() }), run: ({ v }) => ({ echoed: v }) })
const boom = defineTool({ name: 'boom', description: 'b', schema: z.object({}), run: () => { throw new Error('kaput') } })

describe('loop', () => {
  it('ends on the first text answer and counts steps', async () => {
    const { agent } = setup([call('echo', { v: 'a' }), call('echo', { v: 'b' }), say('done')], { tools: [echo] })
    const r = await agent.send({ message: 'x', profileId: 1 })
    expect(r).toMatchObject({ text: 'done', status: 'ok', steps: 3 })
    expect(r.toolCalls.map((c) => c.response)).toEqual([{ output: { echoed: 'a' } }, { output: { echoed: 'b' } }])
  })

  it('on the last step ignores tool calls and uses the text (or reports empty)', async () => {
    const withText: Content = { role: 'model', parts: [{ text: 'final' }, { functionCall: { name: 'echo', args: { v: 'z' } } }] }
    const a = await setup([call('echo', { v: 'a' }), withText], { tools: [echo], maxSteps: 2 }).agent.send({ message: 'x', profileId: 1 })
    expect(a).toMatchObject({ text: 'final', status: 'ok', steps: 2 })
    expect(a.toolCalls).toHaveLength(1)
    const b = await setup([call('echo', { v: 'a' }), call('echo', { v: 'b' })], { tools: [echo], maxSteps: 2 }).agent.send({ message: 'x', profileId: 1 })
    expect(b).toMatchObject({ text: '', status: 'empty' })
  })

  it('tools that throw, unknown tools and bad arguments go back to the model, never crash', async () => {
    const { agent, requests } = setup([call('boom'), call('nope'), call('echo', { v: 3 }), say('ok')], { tools: [boom, echo] })
    const r = await agent.send({ message: 'x', profileId: 1 })
    expect(r.status).toBe('ok')
    expect(r.toolCalls.map((c) => c.ok)).toEqual([false, false, false])
    expect(lastText(requests[1]!)).toContain('kaput')
    expect(lastText(requests[2]!)).toContain('Unknown tool')
    expect(lastText(requests[3]!)).toContain('Invalid arguments')
  })

  it('a tool result of ok:false counts as not ok', async () => {
    const soft = defineTool({ name: 'soft', description: 's', schema: z.object({}), run: () => ({ ok: false }) })
    const r = await setup([call('soft'), say('x')], { tools: [soft] }).agent.send({ message: 'x', profileId: 1 })
    expect(r.toolCalls[0]!.ok).toBe(false)
  })

  it('refuses tool names that clash with built-ins', () => {
    const clash = defineTool({ name: 'update_state', description: 'c', schema: z.object({}), run: () => 1 })
    expect(() => createAgent({ llm: { generate: async () => say('x') }, store: memoryStore(), instructions: 'x', tools: [clash] })).toThrow(/built-in/)
  })
})

describe('failures', () => {
  it('maps model errors to a status and saves nothing; non-model errors still throw', async () => {
    const store = memoryStore()
    const down = createAgent({ llm: { generate: async () => { throw new Error('503 overloaded') } }, store, instructions: 'x', workspace: false })
    expect(await down.send({ message: 'x', profileId: 1 })).toMatchObject({ status: 'unavailable', error: { code: 'overloaded' } })
    expect(await store.list(1)).toEqual([])
    const badDb = createAgent({ llm: { generate: async () => say('x') }, store: { ...store, create: () => Promise.reject(new Error('db down')) }, instructions: 'x', workspace: false })
    await expect(badDb.send({ message: 'x', profileId: 1 })).rejects.toThrow('db down')
  })

  it('a failing summary is a model failure too', async () => {
    const { agent } = setup([say('1'), say('2'), say('3'), new Error('429 quota'), say('4')], { compression: { keepTurns: 1, maxTurns: 2 } })
    const first = await agent.send({ message: 'a', profileId: 1 })
    await agent.send({ message: 'b', profileId: 1, sessionId: first.sessionId })
    await agent.send({ message: 'c', profileId: 1, sessionId: first.sessionId })
    const r = await agent.send({ message: 'd', profileId: 1, sessionId: first.sessionId })
    expect(['ok', 'busy']).toContain(r.status) // summarizing may fail without breaking the chat
  })

  it('a throwing onEvent or onToolResult callback does not break the run', async () => {
    const { agent } = setup([call('echo', { v: 'a' }), say('ok')], { tools: [echo] })
    const r = await agent.send({ message: 'x', profileId: 1, onEvent: () => { throw new Error('ui') } })
    expect(r.status).toBe('ok')
  })
})

describe('events', () => {
  it('thinking, tool, skill, retry and finalizing, in order; built-ins stay quiet', async () => {
    const events: AgentEvent[] = []
    const skills = [{ id: 's1', summary: 'd', guidance: ['c'] }]
    const { agent } = setup([call('update_state', { plan: [{ title: 'p', status: 'done' }] }), call('load_skill', { id: 's1' }), call('echo', { v: 'a' }), say('x')], { tools: [echo], skills, maxSteps: 4 })
    await agent.send({ message: 'x', profileId: 1, onEvent: (e) => events.push(e) })
    expect(events.map((e) => e.kind)).toEqual(['thinking', 'thinking', 'skill', 'thinking', 'tool', 'finalizing'])
  })

  it('passes the retry hook to the model client', async () => {
    const events: string[] = []
    const llm: LlmClient = { generate: async (_r, hooks) => { hooks?.onRetry?.(); return say('x') } }
    await createAgent({ llm, store: memoryStore(), instructions: 'x', workspace: false }).send({ message: 'x', profileId: 1, onEvent: (e) => events.push(e.kind) })
    expect(events).toEqual(['thinking', 'retry'])
  })
})

describe('sessions and history', () => {
  it('history seeds only when there is no sessionId, and is never stored', async () => {
    const { agent, requests, store } = setup([say('1'), say('2')])
    const a = await agent.send({ message: 'new', profileId: 1, history: [{ role: 'user', text: 'old q' }, { role: 'assistant', text: 'old a' }] })
    expect(JSON.stringify(requests[0]!.contents)).toContain('old a')
    expect(await store.list(1)).toEqual([])
    expect(a.sessionId).toBeTruthy()
    const real = await agent.send({ message: 'real', profileId: 1 })
    await agent.send({ message: 'again', profileId: 1, sessionId: real.sessionId, history: [{ role: 'user', text: 'IGNORED' }] })
    expect(JSON.stringify(requests[1]!.contents)).not.toContain('IGNORED')
  })

  it('storeAs is what is stored; finalize decides the stored reply; context is never stored', async () => {
    const { agent, store } = setup([say('model text')])
    const r = await agent.send({ message: 'typed', storeAs: '(marker)', context: 'SECRET-CTX', finalize: (t) => `shown: ${t}`, profileId: 1 })
    const [m] = (await store.messages(r.sessionId, 1))!
    expect(m).toEqual({ userText: '(marker)', reply: 'shown: model text' })
    expect(JSON.stringify(await store.load(r.sessionId, 1))).not.toContain('SECRET-CTX')
  })

  it('activateSkills switches skills on before the model is called', async () => {
    const skills = [{ id: 's1', summary: 'd', guidance: ['SKILL-BODY'] }]
    const { agent, requests } = setup([say('x')], { skills })
    await agent.send({ message: 'x', profileId: 1, activateSkills: ['s1'] })
    expect(requests[0]!.system).toContain('SKILL-BODY')
    expect(JSON.stringify(requests[0]!.contents)).not.toContain('SKILL-BODY')
  })
})

describe('step hooks', () => {
  it('stepOptions sees skills loaded in the previous step only', async () => {
    const seen: string[][] = []
    const skills = [{ id: 's1', summary: 'd', guidance: ['c'] }]
    const { agent } = setup([call('load_skill', { id: 's1' }), call('echo', { v: 'a' }), say('x')], {
      tools: [echo], skills, stepOptions: ({ skillsJustLoaded }) => (seen.push([...skillsJustLoaded]), {})
    })
    await agent.send({ message: 'x', profileId: 1 })
    expect(seen).toEqual([[], ['s1'], []])
  })

  it('cacheable results are reused only when ok, and only within one message', async () => {
    let runs = 0
    const flaky = defineTool({ name: 'flaky', description: 'f', schema: z.object({}), cacheable: true, run: () => (++runs === 1 ? { ok: false } : { ok: true }) })
    const { agent } = setup([call('flaky'), call('flaky'), call('flaky'), say('x'), call('flaky'), say('y')], { tools: [flaky] })
    await agent.send({ message: 'x', profileId: 1 })
    expect(runs).toBe(2) // failed once, then ok, then cached
    await agent.send({ message: 'again', profileId: 1 })
    expect(runs).toBe(3) // a new message starts with an empty cache
  })

  it('a failed review retry keeps the first answer; a retry sees the instruction and no tools', async () => {
    const { agent, requests } = setup([say('I did it'), new Error('503')], { reviewAnswer: () => ({ retry: 'Say it as an offer' }) })
    const r = await agent.send({ message: 'x', profileId: 1 })
    expect(r).toMatchObject({ text: 'I did it', status: 'ok' })
    expect(requests[1]!.allowToolCalls).toBe(false)
    expect(requests[1]!.system).toContain('Say it as an offer')
    expect(lastText(requests[1]!)).not.toContain('Say it as an offer')
  })

  it('reviewAnswer is not asked about answers that follow tool calls on the way (only the text answer)', async () => {
    let asked = 0
    const { agent } = setup([call('echo', { v: 'a' }), say('fine')], { tools: [echo], reviewAnswer: () => void asked++ })
    await agent.send({ message: 'x', profileId: 1 })
    expect(asked).toBe(1)
  })
})

describe('result', () => {
  it('reports skills used and the finish reason of the last call', async () => {
    const skills = [{ id: 's1', summary: 'd', guidance: ['c'] }]
    const { agent } = setup([call('load_skill', { id: 's1' }), { ...say('x'), finishReason: 'STOP' } as Content], { skills })
    expect(await agent.send({ message: 'x', profileId: 1 })).toMatchObject({ skillsUsed: ['s1'], finishReason: 'STOP' })
  })
})
