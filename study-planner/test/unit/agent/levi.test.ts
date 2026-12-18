import { beforeEach, describe, expect, it } from 'vitest'
import { runLevi } from '../../../server/agent/levi'
import type { AgentModelClient, ModelRequest, ModelTurn } from '../../../server/agent/client'
import { MAX_STEPS, PLANNING_THINKING_LEVEL } from '../../../server/agent/config'
import { memoryStore } from '../../../server/harness'
import { exam, item, resetIds, snap, TODAY } from '../helpers'

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Maths'], notes: '' }
const call = (name: string, args: unknown = {}) => ({ name, args })
const toolTurn = (...calls: Array<{ name: string; args: unknown }>): ModelTurn => ({
  text: '',
  functionCalls: calls.map((c, i) => ({ id: `c${i}`, ...c })),
  content: { role: 'model', parts: calls.map((c) => ({ functionCall: { name: c.name, args: c.args as any } })) }
})
const textTurn = (text: string): ModelTurn => ({ text, functionCalls: [], content: { role: 'model', parts: [{ text }] } })

function mock(turns: Array<ModelTurn | Error>) {
  const requests: ModelRequest[] = []
  const client: AgentModelClient = {
    async generate(req) {
      requests.push(structuredClone(req))
      const t = turns[requests.length - 1]
      if (!t) throw new Error('mock ran out of turns')
      if (t instanceof Error) throw t
      return t
    }
  }
  return { client, requests }
}

const behind = () => snap({ exams: [exam({ examDate: '2026-12-19' })], items: [item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-11' })] })
const run = (turns: Array<ModelTurn | Error>, extra: Partial<Parameters<typeof runLevi>[0]> = {}) => {
  const m = mock(turns)
  return runLevi({ message: 'x', snapshot: snap(), profile, client: m.client, ...extra }).then((r) => ({ r, ...m }))
}

beforeEach(() => resetIds())

describe('runLevi', () => {
  it('answers in plain text, with the student context in the request', async () => {
    const { r, requests } = await run([textTurn('Hi Sam!')])
    expect(r.reply).toEqual({ replyText: 'Hi Sam!', intent: 'chat_only' })
    expect(r.steps).toBe(1)
    expect(JSON.stringify(requests[0]!.contents)).toContain('Reply language: English (en)')
    expect(requests[0]!.functionDeclarations!.map((d) => d.name)).toContain('update_state')
  })

  it('takes intent and payload from the proposal tool', async () => {
    const { r } = await run([toolTurn(call('propose', { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-15' }] })), textTurn('Pick one and press Apply.')], { snapshot: behind() })
    expect(r.reply.intent).toBe('edit_plan')
    expect(r.proposedChanges!.map((c) => c.op)).toEqual(['update_item'])
  })

  it('logs invalid arguments as a failed call', async () => {
    const { r } = await run([toolTurn(call('propose', { changes: [{ op: 'add_item', date: 'soon' }] })), textTurn('Which day?')])
    expect(r.toolCalls).toEqual([{ name: 'propose', args: { changes: [{ op: 'add_item', date: 'soon' }] }, ok: false }])
  })

  it('collects skills and memory operations', async () => {
    const { r } = await run([
      toolTurn(
        call('load_skill', { id: 'exam-planning' }),
        call('save_memory', { category: 'like', content: 'Likes flashcards' })
      ),
      textTurn('Noted!')
    ])
    expect(r.skillsUsed).toEqual(['exam-planning'])
    expect(r.memoryOps).toEqual([{ kind: 'save', category: 'like', content: 'Likes flashcards' }])
  })

  it('uses planning thinking after load_skill and on the final step only', async () => {
    const { requests } = await run([toolTurn(call('get_progress')), toolTurn(call('load_skill', { id: 'exam-planning' })), toolTurn(call('get_progress')), toolTurn(call('get_progress')), textTurn('ok')])
    expect(requests.map((q) => q.thinkingLevel)).toEqual([undefined, undefined, PLANNING_THINKING_LEVEL, undefined, PLANNING_THINKING_LEVEL])
    expect(requests.map((q) => !!q.forbidToolCalls)).toEqual([false, false, false, false, true])
  })

  it('falls back when the model keeps calling tools on the last step', async () => {
    const { r, requests } = await run(Array.from({ length: MAX_STEPS }, () => toolTurn(call('get_exams'))))
    expect(requests).toHaveLength(MAX_STEPS)
    expect(r.aiUnavailable).toBe(false)
    expect(r.warnings.join()).toContain('empty or invalid')
  })

  it('keeps a valid proposal when the final answer is empty', async () => {
    const { r } = await run([toolTurn(call('propose', { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-15' }] })), textTurn('')], { snapshot: behind(), profile: { ...profile, locale: 'nl' } })
    expect(r.reply.intent).toBe('edit_plan')
    expect(r.reply.replyText).toMatch(/voorstel/)
  })

  it('returns a friendly fallback when Gemini fails', async () => {
    const { r } = await run([new Error('503 overloaded')])
    expect(r.aiUnavailable).toBe(true)
    expect(r.warnings[0]).toContain('503')
  })

  it('shows the busy message when rate limited before anything was done', async () => {
    const { r } = await run([new Error('429 RESOURCE_EXHAUSTED')])
    expect(r.aiUnavailable).toBe(true)
    expect(r.reply.replyText).toMatch(/Try again in a minute/)
  })

  it('still shows the proposal when rate limited after it was made', async () => {
    const limited = Object.assign(new Error('quota exceeded'), { name: 'GeminiError' })
    const { r } = await run([toolTurn(call('propose', { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-15' }] })), limited], { snapshot: behind() })
    expect(r.aiUnavailable).toBe(false)
    expect(r.reply.intent).toBe('edit_plan')
    expect(r.proposedChanges).toBeDefined()
    expect(r.toolCalls).toEqual([expect.objectContaining({ name: 'propose', ok: true })])
  })

  it('does not report a database failure as an AI failure', async () => {
    const store = { ...memoryStore(), create: () => Promise.reject(new Error('db down')) }
    await expect(run([textTurn('hi')], { session: { store, profileId: 1 } })).rejects.toThrow('db down')
  })

  it('answers crisis messages without calling the model', async () => {
    const { r, requests } = await run([], { message: 'i want to die' })
    expect(requests).toHaveLength(0)
    expect(r.warnings).toContain('guardrail: crisis_wellbeing_trigger')
  })

  it('replays client history', async () => {
    const history = [{ role: 'user' as const, text: 'I have maths on Friday' }, { role: 'assistant' as const, text: 'Which chapters?' }]
    const { requests } = await run([textTurn('ok')], { history, message: 'chapter 4' })
    expect(requests[0]!.contents.slice(0, 2)).toEqual([
      { role: 'user', parts: [{ text: 'I have maths on Friday' }] },
      { role: 'model', parts: [{ text: 'Which chapters?' }] }
    ])
  })

  it('stores a check-in without the sentinel, with the text the student saw', async () => {
    const store = memoryStore()
    const { r } = await run([textTurn('<b>Hey Sam!</b>')], { message: '[CHECKIN]', session: { store, profileId: 1 } })
    expect(r.skillsUsed).toEqual(['proactive-checkin'])
    const messages = await store.messages(r.sessionId!, 1)
    expect(messages![0]!.userText).not.toContain('CHECKIN')
    expect(messages![0]!.reply).toBe(r.reply.replyText)
    expect(messages![0]!.reply).not.toContain('<b>')
  })

  it('applies the check-in instructions to the check-in turn only', async () => {
    const store = memoryStore()
    const first = await run([textTurn('Hey Sam!')], { message: '[CHECKIN]', session: { store, profileId: 1 } })
    expect(JSON.stringify(first.requests[0]!.contents)).toContain('The student did not write anything')
    const next = await run([textTurn('Sure')], { message: 'yes, plan my exam', session: { store, profileId: 1, id: first.r.sessionId } })
    expect(next.r.sessionId).toBe(first.r.sessionId)
    expect(JSON.stringify(next.requests[0]!.contents)).not.toContain('The student did not write anything')
  })

  it('continues a persistent session', async () => {
    const store = memoryStore()
    const first = await run([textTurn('Which chapters?')], { message: 'maths on Friday', session: { store, profileId: 1 } })
    const second = await run([textTurn('ok')], { message: 'chapter 4', session: { store, profileId: 1, id: first.r.sessionId } })
    expect(JSON.stringify(second.requests[0]!.contents)).toContain('maths on Friday')
  })
})
