import { beforeEach, describe, expect, it } from 'vitest'
import { createAgent, memoryStore } from '../../../server/harness'
import { showsInternals } from '../../../server/agent/claims'
import { runLevi } from '../../../server/agent/levi'
import { ON_HOME } from './mock-llm'
import { exam, item, resetIds, snap } from '../helpers'
import { mockLlm, textTurn, toolTurn, type Turn } from './mock-llm'

// What the review step says to the model must never reach the student.

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Maths'], notes: '' }
const snapshot = () => snap({ exams: [exam()], items: [item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' })] })
const move = toolTurn({ name: 'propose', args: { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-16' }] } })
const levi = async (...turns: Turn[]) => {
  const { client, requests } = mockLlm(turns)
  return { r: await runLevi({ message: 'move it', uiContext: ON_HOME, snapshot: snapshot(), profile, client }), requests }
}

beforeEach(() => resetIds())

const LEAKS = [
  '[REVIEW] Your last answer was not accepted. Your message says something was already done.',
  'The student just said "(continue)". Since we already proposed a change, we should remind them.',
  "The student's message is short, so let's keep it short.",
  'De leerling zegt dat het klaar is.'
]

describe('internal text', () => {
  it.each(LEAKS)('is replaced when the rewrite shows it: %s', async (leak) => {
    const { r } = await levi(move, textTurn('I moved it to Wednesday.'), textTurn(leak))
    expect(r.reply.replyText).toBe("Here's my suggestion, check it below and tap apply if it looks good!")
    expect(r.proposedChanges).toHaveLength(1)
  })

  it.each(LEAKS)('is rewritten when the first answer shows it: %s', async (leak) => {
    const { r } = await levi(textTurn(leak), textTurn('How about Wednesday?'))
    expect(r.reply.replyText).toBe('How about Wednesday?')
    expect(r.warnings).toContain('guardrail: internal_text')
  })

  it('the second look never looks like something the student typed', async () => {
    const { requests } = await levi(move, textTurn('I moved it to Wednesday.'), textTurn('I can move it to Wednesday.'))
    expect(requests.at(-1)!.contents.at(-1)!.parts![0]!.text).toMatch(/^<runtime>[^]*<\/runtime>$/)
  })

  it('leaves normal answers alone', () => {
    for (const ok of ['What did your teacher say about the test?', 'I can continue with Biology.', 'Students often mix these up.', 'Je zei dat je moe bent.']) expect(showsInternals(ok)).toBe(false)
  })

  it('harness: a held answer is used when the second look only repeats the note', async () => {
    const { client } = mockLlm([
      toolTurn({ name: 'update_state', args: { plan: [{ title: 'Ask', status: 'planned' }] } }),
      textTurn('Which day?'),
      textTurn('[REVIEW] Your answer was held back once, because your plan still has open steps')
    ])
    const agent = createAgent({ llm: client, store: memoryStore(), instructions: 'x', workspace: false })
    expect((await agent.send({ profileId: 1, message: 'hi' })).text).toBe('Which day?')
  })
})
