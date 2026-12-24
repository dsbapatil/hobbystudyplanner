import { describe, expect, it } from 'vitest'
import type { Content } from '@google/genai'
import { z } from 'zod'
import { createAgent, defineTool, memoryStore, type LlmClient, type LlmRequest } from '../src/index.ts'

const say = (text: string): Content => ({ role: 'model', parts: [{ text }] })
const call = (name: string, args: Record<string, unknown>): Content => ({
  role: 'model',
  parts: [{ functionCall: { name, args }, thoughtSignature: 'sig' }]
})

function setup(replies: Content[], maxSteps = 4) {
  const requests: LlmRequest[] = []
  const llm: LlmClient = {
    async generate(req) {
      requests.push(structuredClone(req))
      return replies.shift()!
    }
  }
  const add = defineTool({
    name: 'add',
    description: 'add',
    schema: z.object({ a: z.number(), b: z.number() }),
    run: ({ a, b }) => a + b
  })
  const agent = createAgent({ llm, store: memoryStore(), instructions: 'test', tools: [add], maxSteps })
  return { agent, requests }
}

describe('harness agent', () => {
  it('answers in plain text', async () => {
    const { agent } = setup([say('hi')])
    expect((await agent.send({ message: 'hello', profileId: 1 })).text).toBe('hi')
  })

  it('runs a tool and replays it, signature included, in the next turn', async () => {
    const { agent, requests } = setup([call('add', { a: 2, b: 3 }), say('5'), say('yes')])
    const first = await agent.send({ message: '2+3?', profileId: 1 })
    await agent.send({ message: 'sure?', profileId: 1, sessionId: first.sessionId })
    const replay = requests[2]!.contents
    expect(replay[0]).toEqual({ role: 'user', parts: [{ text: '2+3?' }] })
    expect(replay[1]!.parts![0]!.thoughtSignature).toBe('sig')
    expect(replay[2]!.parts![0]!.functionResponse!.response).toEqual({ output: 5 })
  })

  it('sends invalid arguments back to the model', async () => {
    const { agent, requests } = setup([call('add', { a: 'x' }), say('sorry')])
    await agent.send({ message: 'go', profileId: 1 })
    expect(JSON.stringify(requests[1]!.contents.at(-1))).toContain('Invalid arguments')
  })

  it('keeps memory and plan across turns but not the update_state calls', async () => {
    const update = call('update_state', { memory: [{ key: 'name', value: 'Sam' }], plan: [{ title: 'revise', status: 'planned' }] })
    const { agent, requests } = setup([update, say('noted'), say('noted'), say('Sam')])
    const first = await agent.send({ message: 'I am Sam', profileId: 1 })
    await agent.send({ message: 'who am I?', profileId: 1, sessionId: first.sessionId })
    const json = JSON.stringify(requests[3]!.contents)
    expect(json).toContain('name: Sam')
    expect(json).toContain('[planned] revise')
    expect(json).not.toContain('update_state')
  })

  it('does not store the per-request context', async () => {
    const { agent, requests } = setup([say('a'), say('b')])
    const first = await agent.send({ message: 'one', profileId: 1, context: 'OLD' })
    await agent.send({ message: 'two', profileId: 1, sessionId: first.sessionId, context: 'NEW' })
    const json = JSON.stringify(requests[1]!.contents)
    expect(json).toContain('NEW')
    expect(json).not.toContain('OLD')
  })

  it('forbids tool calls on the last step', async () => {
    const { agent, requests } = setup([call('add', { a: 1, b: 1 }), say('done')], 2)
    await agent.send({ message: 'go', profileId: 1 })
    expect(requests.map((r) => r.allowToolCalls)).toEqual([true, false])
  })

  it('starts a new session instead of opening one of another profile', async () => {
    const { agent, requests } = setup([say('mine'), say('new')])
    const first = await agent.send({ message: 'secret', profileId: 1 })
    const other = await agent.send({ message: 'hi', profileId: 2, sessionId: first.sessionId })
    expect(other.sessionId).not.toBe(first.sessionId)
    expect(JSON.stringify(requests[1]!.contents)).not.toContain('secret')
  })
})
