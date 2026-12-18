import { z } from 'zod'
import { defineTool, fail } from './define'

export const schedule = defineTool({
  name: 'schedule',
  kind: 'propose',
  description:
    'Save one option of the card that is on the student\'s screen ("Card on the student\'s screen" in the context). Call it ONLY when the student\'s latest message clearly says to go ahead with that option ("yes", "do A", "ja doe maar"). Not for a new wish, a question or a change to the option (use propose then). The app saves it right after your reply.',
  schema: z.object({
    option_id: z.enum(['a', 'b', 'c']).describe('id of the option on the card')
  }),
  run: ({ option_id }, { openProposal, newProposal }) => {
    if (newProposal) {
      return fail('new_card_not_seen', 'You made a new proposal in this turn, so the student has not seen that card yet. Do not save anything: let them look at it first.')
    }
    if (!openProposal?.options.length) {
      return fail('no_open_proposal', 'There is no card with options on the student\'s screen, so there is nothing to save. Make the proposal first (propose) and let them look at it.')
    }
    const option = openProposal.options.find((o) => o.id === option_id)
    if (!option) {
      return fail('unknown_option', `The card has no option "${option_id}".`, { options: openProposal.options.map((o) => o.id) })
    }
    return {
      result: { ok: true, option_id, note: 'The app saves it right after your reply. It is not saved yet: say something like "Saving that now", never that it is done.' },
      applyOption: { id: option_id }
    }
  }
})
