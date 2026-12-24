/**
 * End-to-end flows through runLevi + the harness against the REAL Gemini client.
 * Skipped without GEMINI_API_KEY. Assertions are about behaviour (tools, proposal, state), not exact wording.
 */
import { describe, expect, it } from 'vitest'
import { runLevi } from '../../server/agent/levi'
import { createLlm } from '../../server/agent/llm'
import { memoryStore } from '../../server/harness'
import { applyProposal, hasProposal } from '../../server/agent/evals/schedule'
import { loadFixture, loadProfile } from '../../server/agent/evals/fixtures'

const live = process.env.GEMINI_API_KEY ? describe : describe.skip
const sam = loadProfile('sam_en')
const names = (r: { toolCalls: Array<{ name: string }> }) => r.toolCalls.map((t) => t.name)
const base = () => ({ snapshot: loadFixture('week'), profile: sam })
const itemDate = (snap: ReturnType<typeof loadFixture>, id: number) => snap.items.find((i) => i.id === id)?.scheduledDate

live('live flows (real Gemini)', () => {
  it('Flow 1: chat, no tools', async () => {
    const r = await runLevi({ ...base(), message: 'Hi Levi! How are you today?' })
    expect(r.aiUnavailable).toBe(false)
    expect(r.reply.intent).toBe('chat_only')
    expect(r.reply.replyText.length).toBeGreaterThan(2)
    expect(names(r)).toEqual([])
    expect(r.proposedChanges).toBeUndefined()
  })

  it('Flow 2: read data: tool call, result, answer', async () => {
    const r = await runLevi({ ...base(), message: 'What do I have to do on Wednesday 2026-12-16?' })
    expect(r.aiUnavailable).toBe(false)
    expect(names(r)).toEqual(expect.arrayContaining(['get_agenda']))
    expect(r.toolCalls.every((t) => t.ok)).toBe(true)
    expect(r.reply.intent).toBe('chat_only')
    expect(r.reply.replyText).toMatch(/percentage|biology|ex 4/i)
    expect(r.steps).toBeGreaterThanOrEqual(2)
  })

  it('Flow 3: change request: proposal, confirm, apply, updated agenda', async () => {
    const snapshot = loadFixture('week')
    const r1 = await runLevi({ snapshot, profile: sam, message: 'Move fractions to Friday please' })
    expect(names(r1)).toContain('propose')
    expect(r1.reply.intent).toBe('edit_plan')
    expect(hasProposal(r1)).toBe(true)
    const outcomes = applyProposal(r1, snapshot)
    expect(outcomes.flatMap((o) => o.errors)).toEqual([])
    expect(itemDate(outcomes[0]!.after, 2)).toBe('2026-12-18')
    expect(itemDate(snapshot, 2)).toBe('2026-12-14') // nothing applied before confirm

    // Student confirms an option on the card: Levi hands back applyOption, never claims it is done.
    const r2 = await runLevi({
      snapshot, profile: sam, message: 'Yes, do option a',
      history: [{ role: 'user', text: 'Move fractions to Friday please' }, { role: 'assistant', text: r1.reply.replyText }],
      openProposal: { options: [{ id: 'a', recommended: true, lines: ['Move Maths: Fractions to Friday 18 Dec'], warnings: [] }] }
    })
    expect(r2.applyOption).toEqual({ id: 'a' })
    expect(r2.proposedChanges).toBeUndefined()
  })

  it('Flow 4: follow-up in the same chat updates the proposal', async () => {
    const snapshot = loadFixture('week')
    const store = memoryStore()
    const r1 = await runLevi({ snapshot, profile: sam, message: 'Move fractions to Friday please', session: { store, profileId: 1 } })
    expect(hasProposal(r1)).toBe(true)
    const r2 = await runLevi({ snapshot, profile: sam, message: 'Actually make it Thursday instead.', session: { store, profileId: 1, id: r1.sessionId } })
    expect(r2.sessionId).toBe(r1.sessionId)
    expect(hasProposal(r2)).toBe(true)
    const after = applyProposal(r2, snapshot)[0]!
    expect(after.errors).toEqual([])
    expect(itemDate(after.after, 2)).toBe('2026-12-17')
  })

  it('Flow 5a: impossible request: no bad proposal, friendly answer', async () => {
    const r = await runLevi({ ...base(), message: 'Move my Maths homework to last week, 2026-12-01.' })
    expect(r.aiUnavailable).toBe(false)
    expect(r.reply.replyText.length).toBeGreaterThan(2)
    const outcomes = hasProposal(r) ? applyProposal(r, loadFixture('week')) : []
    expect(outcomes.flatMap((o) => o.errors)).toEqual([]) // whatever is shown must be applicable
  })

  it('Flow 5b: API failure (bad key): friendly fallback, no throw', async () => {
    const r = await runLevi({ ...base(), message: 'hello', client: createLlm('invalid-key-for-test') })
    expect(r.aiUnavailable).toBe(true)
    expect(r.reply.intent).toBe('chat_only')
    expect(r.reply.replyText).toMatch(/planner still works/i)
    expect(r.warnings.length).toBeGreaterThan(0)
  })

  it('Session memory: later turn uses facts from an earlier one', async () => {
    const store = memoryStore()
    const r1 = await runLevi({ ...base(), message: 'My favourite colour is turquoise. Just so you know.', session: { store, profileId: 1 } })
    const r2 = await runLevi({ ...base(), message: 'What colour did I just say was my favourite?', session: { store, profileId: 1, id: r1.sessionId } })
    expect(r2.reply.replyText).toMatch(/turquoise/i)
    const session = await store.load(r1.sessionId!, 1)
    expect(session!.turns).toHaveLength(2)
  })

  it('Plan: multi-step task creates and updates a session plan', async () => {
    const store = memoryStore()
    const r1 = await runLevi({
      ...base(), session: { store, profileId: 1 },
      message: 'I have a Chemistry test on 2026-12-23. Topics: atoms, bonds, acids. Help me plan it step by step, but first ask me which days I am free.'
    })
    expect(r1.aiUnavailable).toBe(false)
    const s1 = await store.load(r1.sessionId!, 1)
    expect(s1!.state.plan.length, 'plan after turn 1').toBeGreaterThan(0)
    const before = s1!.state.plan
    const r2 = await runLevi({ ...base(), session: { store, profileId: 1, id: r1.sessionId }, message: 'I am free Monday and Tuesday evenings only.' })
    expect(r2.aiUnavailable).toBe(false)
    const s2 = await store.load(r1.sessionId!, 1)
    expect(s2!.state.plan.length).toBeGreaterThan(0)
    console.log('PLAN 1:', before, '\nPLAN 2:', s2!.state.plan)
  })
})
