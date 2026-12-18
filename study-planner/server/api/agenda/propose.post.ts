import { z } from 'zod'
import { WEEKDAY_KEYS } from '#shared/types/planner'
import { changesBodySchema } from '#shared/utils/changes-schema'
import { EngineService } from '../../services'

const bodySchema = changesBodySchema.extend({
  params: z
    .object({
      excludeDates: z.array(isoDateSchema).max(366).optional(),
      excludeWeekdays: z.array(z.enum(WEEKDAY_KEYS)).max(7).optional(),
      maxMinutesPerDay: z.number().int().min(0).max(1440).optional(),
      direct: z.boolean().optional()
    })
    .optional()
})

// Works out up to 3 complete options for the requested changes (02-services.md). Writes nothing.
export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  const res = await EngineService.proposeAgenda(profileId, b.today, b.changes, b.params ?? {})
  if (!res.ok) return fail(event, 409, res.error)
  return ok(res.data)
})
