import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createAgent, defineTool, memoryStore, withRetry, type AgentOptions, type LlmClient, type LlmReply, type LlmRequest, type SendInput, type TextEvent } from '../src/index.ts'
import { collectStream, contentsToSteps, stepsToContent } from '../src/interactions.ts'
import { expandPlaceholders } from '../src/placeholders.ts'

const say = (text: string): LlmReply => ({ role: 'model', parts: [{ text }] })
const call = (name: string, args: Record<string, unknown> = {}, text = ''): LlmReply => ({ role: 'model', parts: [...(text ? [{ text }] : []), { functionCall: { name, args } }] })

/** Streams every text in pieces of three characters, so markers are always split. */
function setup(replies: Array<LlmReply | Error>, options: Partial<AgentOptions> = {}, streams = true) {
  const requests: LlmRequest[] = []
  const store = memoryStore()
  const llm: LlmClient = {
    async generate(req, hooks) {
      requests.push(structuredClone(req))
      const next = replies.shift() ?? new Error('mock ran out of replies')
      if (next instanceof Error) throw next
      if (streams) for (const p of next.parts ?? []) for (const piece of p.text?.match(/[\s\S]{1,3}/g) ?? []) hooks?.onText?.(piece)
      return next
    }
  }
  const agent = createAgent({ llm, store, instructions: 'x', workspace: false, ...options })
  const events: TextEvent[] = []
  const send = (message: string, more: Partial<SendInput> = {}) => agent.send({ message, profileId: 1, onText: (e) => events.push(e), ...more })
  const shown = () => events.reduce((s, e) => (e.type === 'reset' ? '' : s + e.text), '')
  return { requests, store, send, events, shown }
}
const rows = [{ name: 'lamp', price: 10 }, { name: 'a|b', price: 12 }]
const list = defineTool({ name: 'list', description: 'l', schema: z.object({}), run: () => ({ rows }) })

describe('placeholders', () => {
  const sources = {
    result: async (k: string) => (k === 't0.r1' ? JSON.stringify({ output: { rows, note: 'see {{memory:secret}}' } }) : k === 't0.r2' ? '{"error":"broken"}' : null),
    memory: (k: string) => (k === 'city' ? 'Utrecht' : k === 'secret' ? 'SECRET' : undefined)
  }
  const expand = async (t: string) => expandPlaceholders(t, sources)

  it('inserts values, parts, tables, csv and json', async () => {
    expect((await expand('In {{memory:city}}: {{result:t0.r1#rows.0.name}}')).text).toBe('In Utrecht: lamp')
    expect((await expand('{{result:t0.r1#rows|table}}')).text.trim()).toBe('| name | price |\n| --- | --- |\n| lamp | 10 |\n| a\\|b | 12 |')
    expect((await expand('{{ result:t0.r1#rows | csv }}')).text).toBe('name,price\nlamp,10\na|b,12')
    expect((await expand('{{tool:t0.r1#rows.0|json}}')).text).toContain('"price": 10')
  })

  it('does not expand markers inside inserted content', async () => {
    expect((await expand('{{result:t0.r1#note}}')).text).toBe('see {{memory:secret}}')
  })

  it('reports what points to nothing, is an error or is written wrong, and leaves other braces alone', async () => {
    const r = await expand('{{result:t9.r9}} {{result:t0.r2}} {{memory:nope}} {{memory:city#constructor}} {{file:a.md}} {{result t0.r1}} {{name}}')
    expect(r.unresolved).toHaveLength(6)
    expect(r.text).toContain('{{name}}')
  })

  it('the user and the stored reply get the content, the model keeps the marker', async () => {
    const s = setup([call('list'), say('All: {{result:t0.r1#rows|table}}'), say('ok')], { tools: [list], placeholders: true })
    const r = await s.send('go')
    expect(JSON.stringify(s.requests[1]!.contents.at(-1))).toContain('"key":"t0.r1"')
    expect(r.text).toContain('| lamp | 10 |')
    expect(s.shown()).toBe(r.text)
    expect(JSON.stringify(s.events)).not.toContain('{{')
    expect((await s.store.messages(r.sessionId, 1))![0]!.reply).toBe(r.text)
    await s.send('next', { sessionId: r.sessionId })
    expect(JSON.stringify(s.requests[2]!.contents)).toContain('{{result:t0.r1#rows|table}}')
  })

  it('gives the model one chance to correct a wrong marker', async () => {
    const s = setup([call('list'), say('{{result:t5.r5}}'), say('{{result:t0.r1#rows.0.name}}')], { tools: [list], placeholders: true })
    expect((await s.send('go')).text).toBe('lamp')
    expect(s.requests[2]!.system).toContain('{{result:t5.r5}}')
    expect((await setup([say('{{result:x}}'), say('{{result:x}}')], { placeholders: true }).send('go')).text).toBe('{{result:x}}')
  })

  it('inserts workspace files, only from the workspace', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ws-'))
    try {
      await writeFile(join(dir, 'a.md'), 'FILE TEXT')
      const s = setup([say('{{file:a.md}} {{file:../x}}'), say('{{file:a.md}} {{file:../x}}')], { placeholders: true, workspace: { dir } })
      expect((await s.send('go')).text).toBe('FILE TEXT {{file:../x}}')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('is off by default: no rules in the prompt, markers stay text', async () => {
    const s = setup([say('{{memory:a}}')])
    expect((await s.send('go')).text).toBe('{{memory:a}}')
    expect(s.requests[0]!.system).not.toContain('INSERTING')
  })
})

describe('streaming', () => {
  it('ends with exactly the text of the result', async () => {
    const s = setup([say('  Hello there, friend. \n')])
    const r = await s.send('hi')
    expect(s.events.length).toBeGreaterThan(3)
    expect(s.shown()).toBe('Hello there, friend.')
    expect(r.text).toBe(s.shown())
    expect(s.events.some((e) => e.type === 'reset')).toBe(false)
  })

  it('takes back words before a tool call and answers that are rewritten', async () => {
    const s = setup([call('list', {}, 'Let me look.'), say('Done!'), say('Shall I do it?')], { tools: [list], reviewAnswer: ({ text }) => (text === 'Done!' ? { retry: 'offer' } : undefined) })
    const r = await s.send('go')
    expect(r.text).toBe('Shall I do it?')
    expect(s.shown()).toBe(r.text)
    expect(s.events.filter((e) => e.type === 'reset')).toHaveLength(2)
  })

  it('shows the first answer again when the rewrite fails', async () => {
    const s = setup([say('Done!'), new Error('503')], { reviewAnswer: () => ({ retry: 'x' }) })
    expect((await s.send('go')).text).toBe('Done!')
    expect(s.shown()).toBe('Done!')
  })

  it('works with a client that cannot stream, and survives a display that throws', async () => {
    const s = setup([say('whole')], {}, false)
    await s.send('go')
    expect(s.events).toEqual([{ type: 'delta', text: 'whole' }])
    expect((await setup([say('fine')]).send('go', { onText: () => { throw new Error('ui') } })).status).toBe('ok')
  })

  it('takes the text back when the model fails after all', async () => {
    const s = setup([call('list', {}, 'Let me look.'), new Error('503')], { tools: [list] })
    expect((await s.send('go')).status).toBe('unavailable')
    expect(s.shown()).toBe('')
  })

  async function* events(list: unknown[]) { yield* list as never[] }
  const start = (index: number, step: object) => ({ event_type: 'step.start', index, step })
  const delta = (index: number, d: object) => ({ event_type: 'step.delta', index, delta: d })
  const done = (status: string) => ({ event_type: 'interaction.completed', interaction: { status } })

  it('puts streamed steps together: signature, text and arguments', async () => {
    const text: string[] = []
    const r = await collectStream(events([
      start(0, { type: 'thought' }), delta(0, { type: 'thought_signature', signature: 'SIG' }),
      start(1, { type: 'model_output' }), delta(1, { type: 'text', text: 'Hel' }), delta(1, { type: 'text', text: 'lo' }),
      start(2, { type: 'function_call', id: 'c1', name: 'f', arguments: {} }), delta(2, { type: 'arguments_delta', arguments: '{"a"' }), delta(2, { type: 'arguments_delta', arguments: ':1}' }),
      done('requires_action')
    ]), (t) => text.push(t), () => {})
    expect(text).toEqual(['Hel', 'lo'])
    expect(stepsToContent(r.steps).parts).toEqual([{ thought: true, thoughtSignature: 'SIG' }, { text: 'Hello' }, { functionCall: { id: 'c1', name: 'f', args: { a: 1 } } }])
  })

  it('never runs a tool call that arrived incomplete, and fails when the stream breaks off', async () => {
    const half = [start(0, { type: 'function_call', id: 'c', name: 'f', arguments: {} }), delta(0, { type: 'arguments_delta', arguments: '{"a"' })]
    const run = (list: unknown[]) => collectStream(events(list), () => {}, () => {})
    expect((await run([...half, done('incomplete')])).steps).toEqual([])
    await expect(run([...half, done('requires_action')])).rejects.toThrow('damaged')
    await expect(run(half)).rejects.toThrow('ended before')
    await expect(run([{ event_type: 'error', error: { message: 'busy', code: '503' } }])).rejects.toMatchObject({ status: 503 })
  })
})

describe('cancelling', () => {
  const never = () => new Promise<never>(() => {})
  const start = (options: Partial<AgentOptions> & Pick<AgentOptions, 'llm'>, more: Partial<SendInput> = {}) => {
    const stop = new AbortController()
    const store = memoryStore()
    const agent = createAgent({ store, instructions: 'x', workspace: false, ...options })
    return { stop, store, done: agent.send({ message: 'go', profileId: 1, signal: stop.signal, ...more }) }
  }

  it('stops waiting for a model that ignores the signal; nothing is saved and nothing arrives later', async () => {
    const events: TextEvent[] = []
    let late = (_: string) => {}
    const c = start({ llm: { generate: (_r, h) => { h!.onText!('part'); late = h!.onText!; return never() } } }, { onText: (e) => events.push(e) })
    setTimeout(() => c.stop.abort(), 5)
    expect(await c.done).toMatchObject({ status: 'cancelled', text: '' })
    late('late')
    await new Promise((r) => setTimeout(r, 5))
    expect(events).toEqual([{ type: 'delta', text: 'part' }])
    expect(await c.store.list(1)).toEqual([])
  })

  it('stops a running tool, passes it the signal, and skips the calls after it', async () => {
    let signal: AbortSignal | undefined
    const after = vi.fn()
    const tool = (name: string, run: (s?: AbortSignal) => unknown) => defineTool({ name, description: name, schema: z.object({}), run: (_a, ctx) => run(ctx.signal) })
    const c = start({
      llm: { generate: async () => ({ role: 'model', parts: ['slow', 'after'].map((name) => ({ functionCall: { name, args: {} } })) }) },
      tools: [tool('slow', (s) => { signal = s; return never() }), tool('after', after)]
    })
    setTimeout(() => c.stop.abort(), 5)
    expect((await c.done).status).toBe('cancelled')
    expect(signal!.aborted).toBe(true)
    expect(after).not.toHaveBeenCalled()
  })

  it('does not call the model when it was cancelled before the start, and ends the wait for a retry', async () => {
    const generate = vi.fn()
    expect((await start({ llm: { generate } }, { signal: AbortSignal.abort() }).done).status).toBe('cancelled')
    expect(generate).not.toHaveBeenCalled()
    const stop = new AbortController()
    const attempt = vi.fn(async () => { throw new Error('503') })
    setTimeout(() => stop.abort(), 5)
    await expect(withRetry(attempt, { signal: stop.signal, backoffMs: [60_000] })).rejects.toThrow('Cancelled')
    expect(attempt).toHaveBeenCalledTimes(1)
  })

  it('the next message in the same session works', async () => {
    const s = setup([say('one'), say('two')])
    const first = await s.send('a')
    expect((await s.send('b', { sessionId: first.sessionId, signal: AbortSignal.abort() })).status).toBe('cancelled')
    expect(await s.send('c', { sessionId: first.sessionId })).toMatchObject({ status: 'ok', text: 'two', sessionId: first.sessionId })
    expect(await s.store.messages(first.sessionId, 1)).toHaveLength(2)
  })
})

describe('keepThoughts', () => {
  const think = (thought: string, reply: LlmReply): LlmReply => ({ ...reply, parts: [{ thought: true, thoughtSignature: `sig-${thought}`, text: thought }, ...reply.parts!] })
  const stored = async (s: ReturnType<typeof setup>, id: string) => (await s.store.load(id, 1))!.turns.at(-1)!.contents
  const replies = () => [think('T1', call('list')), think('T2', say('Done!')), think('T3', say('Shall I?')), say('ok')]
  const reviewAnswer: AgentOptions['reviewAnswer'] = ({ text }) => (text === 'Done!' ? { retry: 'offer' } : undefined)

  it('stores the thoughts in order, also of a rewritten answer, and shows them to nobody else', async () => {
    const s = setup(replies(), { tools: [list], reviewAnswer, keepThoughts: true })
    const r = await s.send('go')
    expect(s.requests.every((q) => q.includeThoughts)).toBe(true)
    const parts = (await stored(s, r.sessionId)).flatMap((c) => c.parts ?? [])
    expect(parts.flatMap((p) => (p.thought && p.text ? [p.text] : p.functionCall ? ['call'] : []))).toEqual(['T1', 'call', 'T2', 'T3'])
    expect(parts.filter((p) => p.thoughtSignature).map((p) => p.thoughtSignature)).toEqual(['sig-T1'])
    expect(r.text + s.shown() + JSON.stringify(await s.store.messages(r.sessionId, 1))).not.toMatch(/T[123]/)
    await s.send('next', { sessionId: r.sessionId })
    expect(JSON.stringify(contentsToSteps(s.requests.at(-1)!.contents))).not.toMatch(/"T[123]"/)
  })

  it('keeps thoughts of a held-back answer once, also when the second look fails', async () => {
    const cut = { ...think('T1', say('Half')), finishReason: 'MAX_TOKENS' }
    for (const [second, expected] of [[think('T2', say('Whole')), ['T1', 'T2']], [new Error('503'), ['T1']]] as const) {
      const s = setup([structuredClone(cut), second as LlmReply | Error], { keepThoughts: true })
      const r = await s.send('go')
      expect((await stored(s, r.sessionId)).flatMap((c) => c.parts ?? []).filter((p) => p.thought && p.text).map((p) => p.text)).toEqual(expected)
    }
  })

  it('is off by default: not asked for and not stored', async () => {
    const s = setup(replies(), { tools: [list], reviewAnswer })
    const r = await s.send('go')
    expect(s.requests.some((q) => q.includeThoughts)).toBe(false)
    expect(JSON.stringify(await stored(s, r.sessionId))).not.toMatch(/"T[123]"/)
  })
})
