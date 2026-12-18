import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { AgendaService } from '../../services'

const bodySchema = z.object({ today: isoDateSchema, date: isoDateSchema, ids: z.array(z.number().int().positive()).min(1).max(100) }).strict()

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { today, ids, date } = await parseBody(event, bodySchema)
  const res = await AgendaService.moveTasks(profileId, today, ids, date)
  if (!res.ok) return fail(event, errorStatus(res.error), res.error)
  return ok(res.data)
})
