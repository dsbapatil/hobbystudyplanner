import { CHECKIN_MARKER } from '../../../agent/levi'
import { neonStore } from '../../../harness'

/** One past chat, as the messages the student saw. */
export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const turns = await neonStore(useDb()).messages(getRouterParam(event, 'id') ?? '', profileId)
  if (!turns) return fail(event, 404, 'not_found')
  const messages = turns.flatMap((t) => [
    ...(t.userText === CHECKIN_MARKER ? [] : [{ role: 'user' as const, text: t.userText }]),
    { role: 'assistant' as const, text: t.reply }
  ])
  return ok({ messages })
})
