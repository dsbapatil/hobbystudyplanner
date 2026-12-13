import { beforeEach, describe, expect, it } from 'vitest'
import type { Content } from '@google/genai'
import { runAgent, extractJsonObject } from '../../../server/agent/loop'
import { createGeminiClient, type AgentModelClient, type ModelRequest, type ModelTurn } from '../../../server/agent/client'
import { MAX_STEPS } from '../../../server/agent/config'
import { exam, item, resetIds, snap, TODAY } from '../helpers'

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Maths'], notes: '' }
const call = (name: string, args: unknown = {}) => ({ name, args })
const toolTurn = (...calls: Array<{ name: string; args: unknown }>): ModelTurn => ({
  text: '',
  functionCalls: calls.map((c, i) => ({ id: `c${i}`, ...c })),
  content: { role: 'model', parts: calls.map((c) => ({ functionCall: { name: c.name, args: c.args as any } })) }
})
const textTurn = (text: string): ModelTurn => ({ text, functionCalls: [], content: { role: 'model', parts: [{ text }] } })
const json = (o: unknown) => textTurn(JSON.stringify(o))

/** Mock client that replays scripted turns and records requests. */
function mock(turns: Array<ModelTurn | Error>) {
  const requests: ModelRequest[] = []
  const snapshots: Content[][] = []
  const client: AgentModelClient = {
    async generate(req) {
      requests.push(req)
      snapshots.push(structuredClone(req.contents))
      const t = turns[requests.length - 1]
      if (!t) throw new Error('mock ran out of turns')
      if (t instanceof Error) throw t
      return t
    }
  }
  return { client, requests, snapshots }
}

beforeEach(() => resetIds())

describe('runAgent', () => {
  it('answers directly with a validated chat_only reply', async () => {
    const m = mock([json({ replyText: 'Hi Sam! What shall we plan?', intent: 'chat_only' })])
    const r = await runAgent({ message: 'hi', snapshot: snap(), profile, client: m.client })
    expect(r.reply).toEqual({ replyText: 'Hi Sam! What shall we plan?', intent: 'chat_only' })
    expect(r.aiUnavailable).toBe(false)
    expect(r.steps).toBe(1)
    expect(m.requests[0]!.systemInstruction).toContain('Reply language: English (en)')
    expect(m.requests[0]!.functionDeclarations!.length).toBe(9)
  })

  it('multi-step: read tool then propose tool, payload carried from the tool result', async () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-19' })], items: [item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-11' })] })
    const m = mock([
      toolTurn(call('get_overdue')),
      toolTurn(call('propose_reshuffle')),
      // The model tries to smuggle its own payload: it must be ignored.
      json({ replyText: 'Pick an option and press Apply.', intent: 'reshuffle', payload: { reshuffleOptions: [{ id: 'bogus', moves: [] }] } })
    ])
    const r = await runAgent({ message: "I'm behind", snapshot: s, profile, client: m.client })
    expect(r.steps).toBe(3)
    expect(r.toolCalls.map((t) => t.name)).toEqual(['get_overdue', 'propose_reshuffle'])
    expect(r.reply.intent).toBe('reshuffle')
    expect(r.reply.targetMode).toBe('behind_schedule')
    expect(r.reply.payload!.reshuffleOptions!.map((o) => o.id)).toContain('fill_next')
    expect(JSON.stringify(r.reply.payload)).not.toContain('bogus')
    // The tool result was sent back as a functionResponse in the next request.
    const last = m.snapshots[2]!.at(-1)!
    expect(last.role).toBe('user')
    expect((last.parts![0] as any).functionResponse.name).toBe('propose_reshuffle')
    expect((last.parts![0] as any).functionResponse.response.output.ok).toBe(true)
  })

  it('handles parallel function calls in one step', async () => {
    const m = mock([toolTurn(call('get_exams'), call('get_overdue'), call('find_free_slots', { count: 3 })), json({ replyText: 'ok', intent: 'chat_only' })])
    const r = await runAgent({ message: 'overview', snapshot: snap(), profile, client: m.client })
    expect(r.toolCalls.map((t) => t.name)).toEqual(['get_exams', 'get_overdue', 'find_free_slots'])
    expect(m.snapshots[1]!.at(-1)!.parts).toHaveLength(3)
  })

  it('latest proposal wins and invalid tool args are returned to the model, not thrown', async () => {
    const s = snap({ exams: [exam({ id: 1, examDate: '2026-12-22' })], items: [item({ category: 'homework' }), item({ category: 'exam_prep', examId: 1 })] })
    const m = mock([
      toolTurn(call('propose_item', { date: 'soon' })),
      toolTurn(call('propose_lighten_day', { date: TODAY })),
      json({ replyText: 'I made a lighter option for today. Press Apply to use it.', intent: 'lighten_today' })
    ])
    const r = await runAgent({ message: "I'm tired", snapshot: s, profile, client: m.client })
    expect(r.toolCalls).toEqual([
      { name: 'propose_item', args: { date: 'soon' }, ok: false },
      expect.objectContaining({ name: 'propose_lighten_day', ok: true })
    ])
    expect((m.snapshots[1]!.at(-1)!.parts![0] as any).functionResponse.response.output.error).toBe('invalid_arguments')
    expect(r.reply.intent).toBe('lighten_today')
    expect(r.reply.payload!.reshuffleOptions![0]!.id).toBe('lighten')
  })

  it('stops after MAX_STEPS, disabling tools on the last step', async () => {
    const loopCalls = Array.from({ length: MAX_STEPS - 1 }, () => toolTurn(call('get_exams')))
    const m = mock([...loopCalls, json({ replyText: 'Here is what I found.', intent: 'chat_only' })])
    const r = await runAgent({ message: 'x', snapshot: snap(), profile, client: m.client })
    expect(m.requests).toHaveLength(MAX_STEPS)
    expect(r.steps).toBe(MAX_STEPS)
    expect(m.requests.slice(0, -1).every((q) => q.functionDeclarations?.length)).toBe(true)
    expect(m.requests.at(-1)!.functionDeclarations).toBeUndefined()
    expect(m.requests.at(-1)!.responseJsonSchema).toBeDefined()
    expect(r.reply.replyText).toBe('Here is what I found.')
  })

  it('ignores function calls requested on the forced final step', async () => {
    const m = mock(Array.from({ length: MAX_STEPS }, () => toolTurn(call('get_exams'))))
    const r = await runAgent({ message: 'x', snapshot: snap(), profile, client: m.client })
    expect(m.requests).toHaveLength(MAX_STEPS)
    expect(r.reply.intent).toBe('chat_only')
    expect(r.aiUnavailable).toBe(false)
    expect(r.warnings.join()).toContain('not valid JSON')
  })

  it('malformed final JSON falls back to a friendly chat_only reply (localized)', async () => {
    const m = mock([textTurn('{"replyText": "oops", "intent": ')])
    const r = await runAgent({ message: 'x', snapshot: snap(), profile: { ...profile, locale: 'nl' }, client: m.client })
    expect(r.reply.intent).toBe('chat_only')
    expect(r.reply.replyText).toMatch(/Sorry/)
    expect(r.reply.replyText).toMatch(/Kun je/)
    expect(r.aiUnavailable).toBe(false)
  })

  it('accepts plain prose as a chat_only answer, tolerates code fences, coerces unknown intent', async () => {
    const prose = await runAgent({ message: 'x', snapshot: snap(), profile, client: mock([textTurn('Sure, short breaks help!')]).client })
    expect(prose.reply).toEqual({ replyText: 'Sure, short breaks help!', intent: 'chat_only' })
    const fenced = await runAgent({ message: 'x', snapshot: snap(), profile, client: mock([textTurn('```json\n{"replyText":"Hello","intent":"dance"}\n```')]).client })
    expect(fenced.reply).toEqual({ replyText: 'Hello', intent: 'chat_only' })
  })

  it('downgrades an intent that has no proposal behind it', async () => {
    const r = await runAgent({ message: 'x', snapshot: snap(), profile, client: mock([json({ replyText: 'Done, I planned it!', intent: 'plan_exam' })]).client })
    expect(r.reply.intent).toBe('chat_only')
    expect(r.reply.payload).toBeUndefined()
    expect(r.warnings.join()).toContain('without a proposal')
  })

  it('chat_only from the model suppresses a proposal made earlier', async () => {
    const m = mock([toolTurn(call('propose_exam_plan', { subject: 'X', title: 'T', exam_date: '2026-12-21', topics: ['a'] })), json({ replyText: 'No problem, never mind.', intent: 'chat_only' })])
    const r = await runAgent({ message: 'x', snapshot: snap(), profile, client: m.client })
    expect(r.reply.payload).toBeUndefined()
  })

  it('exposes a proposed single item', async () => {
    const m = mock([toolTurn(call('propose_item', { date: TODAY, subject: 'Maths', category: 'homework', topic: 'Ex 7' })), json({ replyText: 'Looks good, confirm it.', intent: 'add_item' })])
    const r = await runAgent({ message: 'add', snapshot: snap(), profile, client: m.client })
    expect(r.reply.intent).toBe('add_item')
    expect(r.proposedItem).toMatchObject({ date: TODAY, topicOrSection: 'Ex 7' })
  })

  it('show_widget sets targetMode and uiAction when there is no proposal', async () => {
    const m = mock([toolTurn(call('show_widget', { mode: 'exam_planning' })), json({ replyText: 'Paste your topics.', intent: 'chat_only' })])
    const r = await runAgent({ message: 'new exam', snapshot: snap(), profile, client: m.client })
    expect(r.reply.targetMode).toBe('exam_planning')
    expect(r.reply.uiAction).toEqual({ view: 'calendar', openExamWizard: true })
    expect(r.reply.payload).toBeUndefined()
  })

  it('show_widget supports switching views, focusing a date, and opening a task notebook', async () => {
    const examsM = mock([toolTurn(call('show_widget', { view: 'exams' })), json({ replyText: 'Here are your exams.', intent: 'chat_only' })])
    const examsR = await runAgent({ message: 'show exams', snapshot: snap(), profile, client: examsM.client })
    expect(examsR.reply.uiAction).toEqual({ view: 'exams' })

    const notesM = mock([toolTurn(call('show_widget', { view: 'notes', subject: 'Biology' })), json({ replyText: 'Opening Biology notes.', intent: 'chat_only' })])
    const notesR = await runAgent({ message: 'bio notes', snapshot: snap(), profile, client: notesM.client })
    expect(notesR.reply.uiAction).toEqual({ view: 'notes', subject: 'Biology' })

    const existing = item({ id: 42 })
    const bookM = mock([toolTurn(call('show_widget', { task_id: 42 })), json({ replyText: 'Opened your notebook.', intent: 'chat_only' })])
    const bookR = await runAgent({ message: 'open task 42', snapshot: snap({ items: [existing] }), profile, client: bookM.client })
    expect(bookR.reply.uiAction).toEqual({ openTaskId: 42 })

    const dateM = mock([toolTurn(call('show_widget', { focus_date: '2026-12-18' })), json({ replyText: 'Showing Friday.', intent: 'chat_only' })])
    const dateR = await runAgent({ message: 'show friday', snapshot: snap(), profile, client: dateM.client })
    expect(dateR.reply.uiAction).toEqual({ view: 'calendar', focusDate: '2026-12-18' })
  })

  it('Gemini error -> friendly fallback with aiUnavailable', async () => {
    const r = await runAgent({ message: 'x', snapshot: snap(), profile, client: mock([new Error('503 overloaded')]).client })
    expect(r.aiUnavailable).toBe(true)
    expect(r.reply.intent).toBe('chat_only')
    expect(r.reply.replyText.length).toBeGreaterThan(10)
    expect(r.warnings[0]).toContain('503')
  })

  it('Gemini error in a later step also falls back', async () => {
    const r = await runAgent({ message: 'x', snapshot: snap(), profile, client: mock([toolTurn(call('get_exams')), new Error('timeout')]).client })
    expect(r.aiUnavailable).toBe(true)
  })

  it('createGeminiClient refuses to start without a key', () => {
    expect(() => createGeminiClient('')).toThrow(/GEMINI_API_KEY/)
  })

  it('sends at most 6 history messages, starting with a user turn, then the new message', async () => {
    const history = Array.from({ length: 10 }, (_, i) => ({ role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant', text: `m${i}` }))
    const m = mock([json({ replyText: 'ok', intent: 'chat_only' })])
    await runAgent({ message: 'latest', history, snapshot: snap(), profile, client: m.client })
    const sent = m.requests[0]!.contents
    // Last 6 are m4..m9; m4 is a user message, so nothing else is dropped.
    expect(sent.map((c) => (c.parts![0] as any).text)).toEqual(['m4', 'm5', 'm6', 'm7', 'm8', 'm9', 'latest'])
    expect(sent[0]!.role).toBe('user')
    const odd = mock([json({ replyText: 'ok', intent: 'chat_only' })])
    await runAgent({ message: 'latest', history: [{ role: 'assistant', text: 'welcome' }], snapshot: snap(), profile, client: odd.client })
    expect(odd.requests[0]!.contents).toHaveLength(1)
  })
})

describe('extractJsonObject', () => {
  it('finds JSON in noise and rejects garbage', () => {
    expect(extractJsonObject('Here: {"a":1} thanks')).toEqual({ a: 1 })
    expect(extractJsonObject('no json')).toBeUndefined()
    expect(extractJsonObject('{broken')).toBeUndefined()
  })
})
