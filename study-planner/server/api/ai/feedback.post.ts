import { z } from 'zod'
import { INTENTS } from '../../agent/types'
import { PROMPT_VERSION } from '../../agent/prompts/system'
import { logAgentIssue } from '../../utils/agent-issues'

const bodySchema = z.object({ kind: z.literal('proposal_rejected'), intent: z.enum(INTENTS) })

/** Student dismissed a proposal Levi made. Stores only the intent (no text, no profile id). */
export default defineApiHandler(async (event) => {
  requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  const promptVersion = (await customPromptText()) ? `${PROMPT_VERSION}+custom` : PROMPT_VERSION
  void logAgentIssue(
    { source: 'signal', category: 'proposal_rejected', severity: 1, intent: b.intent, promptVersion },
    { event: event as never }
  )
  return ok({ logged: true })
})
