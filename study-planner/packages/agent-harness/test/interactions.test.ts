import { describe, expect, it } from 'vitest'
import type { Content, Interactions } from '@google/genai'
import { z } from 'zod'
import { createAgent, defineTool, memoryStore, type LlmClient, type LlmRequest } from '../src/index.ts'
import { contentsToSteps, finishReasonOf, stepsToContent, toInteractionTool, usageOf } from '../src/interactions.ts'

type Step = Interactions.Step

describe('contentsToSteps', () => {
  it('turns a signature part into a thought step, in place, before the calls it belongs to', () => {
    const steps = contentsToSteps([
      { role: 'user', parts: [{ text: 'hi' }] },
      { role: 'model', parts: [{ thought: true, thoughtSignature: 'SIG1' }, { functionCall: { id: 'c1', name: 'a', args: { x: 1 } } }, { functionCall: { id: 'c2', name: 'b', args: {} } }] },
      { role: 'user', parts: [{ functionResponse: { id: 'c1', name: 'a', response: { output: 1 } } }, { functionResponse: { id: 'c2', name: 'b', response: { output: 2 } } }] },
      { role: 'model', parts: [{ thought: true, thoughtSignature: 'SIG2' }, { text: 'done' }] }
    ])
    expect(steps).toEqual([
      { type: 'user_input', content: [{ type: 'text', text: 'hi' }] },
      { type: 'thought', signature: 'SIG1' },
      { type: 'function_call', id: 'c1', name: 'a', arguments: { x: 1 } },
      { type: 'function_call', id: 'c2', name: 'b', arguments: {} },
      { type: 'function_result', call_id: 'c1', name: 'a', result: { output: 1 } },
      { type: 'function_result', call_id: 'c2', name: 'b', result: { output: 2 } },
      { type: 'thought', signature: 'SIG2' },
      { type: 'model_output', content: [{ type: 'text', text: 'done' }] }
    ])
  })

  it('keeps a signature of the old generateContent API (on the call itself) as a thought step', () => {
    const steps = contentsToSteps([{ role: 'model', parts: [{ functionCall: { id: 'c1', name: 'a', args: {} }, thoughtSignature: 'OLD' }, { functionCall: { id: 'c2', name: 'b', args: {} } }] }])
    expect(steps.map((s) => s.type)).toEqual(['thought', 'function_call', 'function_call'])
    expect(steps[0]).toEqual({ type: 'thought', signature: 'OLD' })
  })

  it('never sends thought summaries or unsigned thoughts back', () => {
    const steps = contentsToSteps([{ role: 'model', parts: [{ thought: true, text: 'thinking...' }, { thought: true, thoughtSignature: 'S', text: 'summary' }, { text: 'answer' }] }])
    expect(steps).toEqual([{ type: 'thought', signature: 'S' }, { type: 'model_output', content: [{ type: 'text', text: 'answer' }] }])
  })

  it('gives calls without ids (old stored turns) a made-up id that their responses share', () => {
    const steps = contentsToSteps([
      { role: 'model', parts: [{ functionCall: { name: 'a', args: {} } }, { functionCall: { name: 'a', args: { n: 2 } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'a', response: { r: 1 } } }, { functionResponse: { name: 'a', response: { r: 2 } } }] }
    ]) as Array<Step & { id?: string; call_id?: string }>
    expect(steps[0]!.id).toBeTruthy()
    expect(steps[0]!.id).not.toBe(steps[1]!.id)
    expect(steps[2]!.call_id).toBe(steps[0]!.id)
    expect(steps[3]!.call_id).toBe(steps[1]!.id)
  })

  it('sends attachments as typed media in the user input', () => {
    const [step] = contentsToSteps([{ role: 'user', parts: [{ text: 'see' }, { inlineData: { mimeType: 'image/png', data: 'AAA' } }, { inlineData: { mimeType: 'application/pdf', data: 'BBB' } }] }])
    expect(step).toEqual({
      type: 'user_input',
      content: [{ type: 'text', text: 'see' }, { type: 'image', data: 'AAA', mime_type: 'image/png' }, { type: 'document', data: 'BBB', mime_type: 'application/pdf' }]
    })
  })
})

describe('stepsToContent and helpers', () => {
  it('keeps the signature in place and the summary as thought text', () => {
    const content = stepsToContent([
      { type: 'thought', signature: 'S', summary: [{ type: 'text', text: 'plan' }] },
      { type: 'function_call', id: 'c1', name: 'a', arguments: { x: 1 } },
      { type: 'model_output', content: [{ type: 'text', text: 'hi' }] }
    ])
    expect(content).toEqual({ role: 'model', parts: [{ thought: true, thoughtSignature: 'S', text: 'plan' }, { functionCall: { id: 'c1', name: 'a', args: { x: 1 } } }, { text: 'hi' }] })
  })

  it('round-trips a model reply unchanged', () => {
    const steps: Step[] = [{ type: 'thought', signature: 'S' }, { type: 'function_call', id: 'c1', name: 'a', arguments: {} }]
    expect(contentsToSteps([stepsToContent(steps)])).toEqual(steps)
  })

  it('maps status, tools and usage', () => {
    expect(finishReasonOf('completed')).toBe('STOP')
    expect(finishReasonOf('requires_action')).toBe('STOP')
    expect(finishReasonOf('incomplete')).toBe('MAX_TOKENS')
    expect(toInteractionTool({ name: 't', description: 'd', parametersJsonSchema: { type: 'object' } })).toEqual({ type: 'function', name: 't', description: 'd', parameters: { type: 'object' } })
    expect(usageOf({ total_input_tokens: 10, total_cached_tokens: 4, total_output_tokens: 2, total_thought_tokens: 1 })).toEqual({ inputTokens: 10, cachedTokens: 4, outputTokens: 2, thoughtTokens: 1 })
  })
})

// The rule the API enforces (400 otherwise): in the current turn, every function call must come after its thought signature.
describe('agent keeps thought signatures in the current turn', () => {
  let n = 0
  const signedCall = (name: string, args: Record<string, unknown> = {}): Content => ({ role: 'model', parts: [{ thought: true, thoughtSignature: `SIG${++n}` }, { functionCall: { id: `c${n}`, name, args } }] })
  const signedText = (text: string): Content => ({ role: 'model', parts: [{ thought: true, thoughtSignature: `SIG${++n}` }, { text }] })

  function check(request: LlmRequest) {
    const steps = contentsToSteps(request.contents)
    const lastUser = steps.map((s) => s.type).lastIndexOf('user_input')
    let signed = false
    for (const step of steps.slice(lastUser + 1)) {
      if (step.type === 'thought' && step.signature) signed = true
      if (step.type === 'function_call') expect(signed, `unsigned call ${step.name}`).toBe(true)
      if (step.type === 'function_result') signed = false
    }
  }

  it('across tool steps, paging, update_state, skills, cached tools and a second message', async () => {
    const big = defineTool({ name: 'big', description: 'b', schema: z.object({}), cacheable: true, run: () => ({ text: 'x'.repeat(500) }) })
    const echo = defineTool({ name: 'echo', description: 'e', schema: z.object({ v: z.string() }), run: ({ v }) => ({ v }) })
    const replies: Content[] = [
      signedCall('big'), signedCall('big'), signedCall('update_state', { plan: [{ title: 'p', status: 'done' }] }), signedCall('load_skill', { id: 's1' }),
      signedCall('echo', { v: 'a' }), signedText('first answer'),
      signedCall('echo', { v: 'b' }), signedText('second answer')
    ]
    const requests: LlmRequest[] = []
    const llm: LlmClient = { async generate(req) { requests.push(structuredClone(req)); return replies.shift()! } }
    const store = memoryStore()
    const agent = createAgent({
      llm, store, instructions: 'test', workspace: false, tools: [big, echo], pageChars: 100,
      skills: [{ id: 's1', summary: 'd', guidance: ['i'] }], compression: { keepTurns: 1, maxTurns: 1, contextTokens: 700 }
    })
    const first = await agent.send({ message: 'one', profileId: 1 })
    expect(first.text).toBe('first answer')
    await agent.send({ message: 'two', profileId: 1, sessionId: first.sessionId })
    expect(requests.length).toBeGreaterThan(7)
    for (const r of requests) check(r)
  })
})
