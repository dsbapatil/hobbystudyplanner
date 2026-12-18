import { z } from 'zod'
import { defineTool, fail } from './define'

export const schedule = defineTool({
  name: 'schedule',
  kind: 'propose',
  description:
    'Save one option of the card that is on the student\'s screen ("Card on the student\'s screen" in the context). Call it ONLY when the student\'s latest message clearly says to go ahead with that option ("yes", "do A", "ja doe maar"). Not for a new wish, a question or a change to the option (use propose_changes then). Pass override: true only when the option needs it AND the student explicitly accepted its warning ("do it anyway", "yes, I know it breaks my rule"). The app saves it right after your reply.',
  schema: z.object({
    option_id: z.enum(['a', 'b', 'c']).describe('id of the option on the card'),
    override: z.boolean().optional().describe('true only when the student explicitly accepted the warning of this option')
  }),
  run: ({ option_id, override }, { openProposal, newProposal }) => {
    if (newProposal) {
      return fail('new_card_not_seen', 'You made a new proposal in this turn, so the student has not seen that card yet. Do not save anything: let them look at it first.')
    }
    if (!openProposal?.options.length) {
      return fail('no_open_proposal', 'There is no card with options on the student\'s screen, so there is nothing to save. Make the proposal first (propose_changes) and let them look at it.')
    }
    const option = openProposal.options.find((o) => o.id === option_id)
    if (!option) {
      return fail('unknown_option', `The card has no option "${option_id}".`, { options: openProposal.options.map((o) => o.id) })
    }
    if (option.needsOverride && override !== true) {
      return fail('override_required', 'This option breaks a planning rule. Do not save it: tell the student the warning in a few words and ask if they want to do it anyway. Only call schedule with override: true after they say yes to that.', { warnings: option.warnings })
    }
    return {
      result: { ok: true, option_id, note: 'The app saves it right after your reply. It is not saved yet: say something like "Saving that now", never that it is done.' },
      applyOption: { id: option_id, override: option.needsOverride }
    }
  }
})
