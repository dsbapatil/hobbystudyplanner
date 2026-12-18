import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { CalendarService } from '../../../services'

const querySchema = z.object({ today: isoDateSchema })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const { today } = parseQuery(event, querySchema)
  const res = await CalendarService.removeCommitment(profileId, today, id)
  if (!res.ok) return fail(event, errorStatus(res.error), res.error)
  return ok({ deletedId: id })
})
