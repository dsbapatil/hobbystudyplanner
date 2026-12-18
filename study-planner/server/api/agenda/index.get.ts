import { z } from 'zod'
import { AgendaService } from '../../services'

const querySchema = z.object({
  today: isoDateSchema,
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional()
})

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { today, from, to } = parseQuery(event, querySchema)
  const res = await AgendaService.getAgenda(profileId, today, from, to)
  if (!res.ok) return fail(event, 400, res.error)
  return ok(res.data)
})
