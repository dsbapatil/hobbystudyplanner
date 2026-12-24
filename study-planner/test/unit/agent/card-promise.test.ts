import { beforeEach, describe, expect, it } from 'vitest'
import { NO_CARD, promisesCard } from '../../../server/agent/claims'
import { runLevi } from '../../../server/agent/levi'
import { ON_HOME } from './mock-llm'
import { mockLlm, textTurn, toolTurn, type Turn } from './mock-llm'
import { resetIds, snap } from '../helpers'

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Maths'], notes: '' }
const PROMISE = 'I can add your Chinese exam for January 4th. Check the card and press Apply!'
const card = { options: [{ id: 'a' as const, recommended: true, lines: ['Add exam'], warnings: [] }] }
const run = (turns: Turn[], extra = {}) => runLevi({ message: 'add chinese exam on 4th january', snapshot: snap(), profile, client: mockLlm(turns).client, uiContext: ON_HOME, ...extra })

beforeEach(() => resetIds())

describe('a reply only points at a card that exists', () => {
  it('recognises the promise in English and Dutch', () => {
    for (const t of [PROMISE, 'Have a look at the card!', 'Kijk op het kaartje.', 'Druk op Toepassen.']) expect(promisesCard(t)).toBe(true)
    for (const t of ['Which topics are on the test?', 'Try flashcards for this.', "Here's Friday!"]) expect(promisesCard(t)).toBe(false)
  })

  it('asks the model to rewrite it when nothing was proposed', async () => {
    const r = await run([textTurn(PROMISE), textTurn('Which topics are on it?')])
    expect(r.reply.replyText).toBe('Which topics are on it?')
  })

  it('replaces it when the model insists', async () => {
    expect((await run([textTurn(PROMISE), textTurn(PROMISE)])).reply.replyText).toBe(NO_CARD.en)
  })

  it('leaves it when there is a card, new or still open', async () => {
    const add = { name: 'propose', args: { changes: [{ op: 'add_exam', subject: 'Chinese', title: 'Chinese', exam_date: '2027-01-04', topics: ['Unit 1'] }] } }
    const made = await run([toolTurn(add), textTurn(PROMISE)])
    expect(made.proposedChanges).toHaveLength(1)
    expect(made.reply.replyText).toBe(PROMISE)
    expect((await run([textTurn(PROMISE)], { openProposal: card })).reply.replyText).toBe(PROMISE)
  })
})
