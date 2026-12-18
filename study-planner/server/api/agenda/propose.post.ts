import { z } from 'zod'
import { WEEKDAY_KEYS } from '#shared/types/planner'
import { changesBodySchema } from '#shared/utils/changes-schema'
import { fingerprint, propose } from '#shared/utils/engine'

const bodySchema = changesBodySchema.extend({
  params: z
    .object({
      excludeDates: z.array(isoDateSchema).max(366).optional(),
      excludeWeekdays: z.array(z.enum(WEEKDAY_KEYS)).max(7).optional(),
      maxMinutesPerDay: z.number().int().min(0).max(1440).optional()
    })
    .optional()
})

// Works out up to 3 complete options for the requested changes (spec 6.1.3). Writes nothing.
export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  const [snapshot, profile] = await Promise.all([loadSnapshot(profileId, b.today), loadProfile(profileId)])
  const result = propose(b.changes, snapshot, b.params ?? {}, { subjects: profile?.subjects, locale: profile?.locale ?? 'en' })
  return ok({ ...result, fingerprint: fingerprint(snapshot) })
})
