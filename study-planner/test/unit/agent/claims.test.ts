import { describe, expect, it } from 'vitest'
import { claimsDone } from '../../../server/agent/claims'
import { runLevi } from '../../../server/agent/levi'
import { executeTool } from '../../../server/agent/tools'
import type { AgentModelClient, ModelRequest, ModelTurn } from '../../../server/agent/client'
import { exam, item, snap } from '../helpers'

describe('claimsDone', () => {
  it.each([
    "I've added the maths exercises for today.",
    'I’ve moved your history test to Friday.',
    "I've set test revision sessions to an hour instead.",
    'I added your maths revision for the day before the test.',
    "Got it, I've noted that down and updated your plan.",
    'Ik heb de samenvatting voor Engels op zaterdag gezet.',
    'Ik heb je oefenstof alvast naar morgen verplaatst.',
    'Ik heb de oefentoetsen doorgeschoven naar morgen.',
    'Het is verplaatst.',
    "I've adjusted your school days to 40 minutes.",
    'Ik heb het oefenen wat lichter gemaakt.'
  ])('claim: %s', (text) => expect(claimsDone(text)).toBe(true))

  it.each([
    'I can move your test to Friday. Tap Apply!',
    "I've set up a plan for your test, have a look and press Save.",
    "I've put together two options.",
    "I haven't moved anything yet.",
    'Homework stays on Wednesday, so it can’t be moved.',
    'Ik heb een plan voor je klaargezet. Druk op Opslaan.',
    'Ik heb nog niets verplaatst.',
    'Er is nog niets opgeslagen.',
    'Zal ik het naar zaterdag verplaatsen?'
  ])('no claim: %s', (text) => expect(claimsDone(text)).toBe(false))
})

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Maths'], notes: '' }
const text = (t: string): ModelTurn => ({ text: t, functionCalls: [], content: { role: 'model', parts: [{ text: t }] } })
const tool = (name: string, args: unknown): ModelTurn => ({ text: '', functionCalls: [{ id: 'c', name, args }], content: { role: 'model', parts: [{ functionCall: { name, args: args as Record<string, unknown> } }] } })
function mock(turns: ModelTurn[]) {
  const requests: ModelRequest[] = []
  const client: AgentModelClient = {
    async generate(req) {
      requests.push(structuredClone(req))
      const t = turns[requests.length - 1]
      if (!t) throw new Error('mock ran out of turns')
      return t
    }
  }
  return { client, requests }
}
const today = snap({ exams: [exam({ id: 1, examDate: '2026-12-22' })], items: [item({ id: 5, category: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' })] })
const move = tool('propose_changes', { changes: [{ op: 'update_item', item_id: 5, date: '2026-12-17' }] })

describe('runLevi never tells the student it is already done', () => {
  const run = (turns: ModelTurn[]) => runLevi({ message: 'move it to thursday', snapshot: today, profile, client: mock(turns).client })

  it('asks the model to rewrite the claim as an offer', async () => {
    const r = await run([move, text("I've moved it to Thursday!"), text('I can move it to Thursday. Tap Apply!')])
    expect(r.reply.replyText).toBe('I can move it to Thursday. Tap Apply!')
    expect(r.reply.intent).toBe('edit_plan')
  })

  it('uses the standard line when the rewrite still claims it', async () => {
    const r = await run([move, text("I've moved it to Thursday!"), text("I've moved it!")])
    expect(claimsDone(r.reply.replyText)).toBe(false)
    expect(r.proposedChanges).toHaveLength(1)
  })

  it('without a proposal it says nothing changed', async () => {
    const r = await run([text("I've moved your maths to tomorrow!"), text("I've moved it!")])
    expect(r.reply.replyText).toMatch(/haven't changed anything/)
  })
})

describe('deleting needs the student to have asked', () => {
  const call = (op: object, studentSaid?: string) => executeTool('propose_changes', { changes: [op] }, { snapshot: today, profile, ...(studentSaid !== undefined ? { studentSaid } : {}) })
  const del = { op: 'delete_item', item_id: 5 }

  it.each(['This plan is stupid, make me a new one', "I'm behind, help", 'Dit plan is stom, maak een nieuwe', 'move it to friday'])('refused: %s', (said) => {
    expect(call(del, said).result).toMatchObject({ ok: false, error: 'delete_not_asked' })
    expect(call({ op: 'delete_exam', exam_id: 1 }, said).proposal).toBeUndefined()
  })

  it.each(['My test is cancelled, take it out', 'remove fractions', 'Mijn toets gaat niet door', 'haal breuken maar weg', 'Shall I remove Fractions?\nyes'])('allowed: %s', (said) => {
    expect(call(del, said).ok).toBe(true)
  })

  it('is wired to the student message', async () => {
    const r = await runLevi({ message: 'this plan is stupid', snapshot: today, profile, client: mock([tool('propose_changes', { changes: [del] }), text('What would you like different?')]).client })
    expect(r.proposedChanges).toBeUndefined()
  })
})
