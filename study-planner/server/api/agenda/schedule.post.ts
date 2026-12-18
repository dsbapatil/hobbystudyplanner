import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { proposedChangeSchema } from '#shared/utils/changes-schema'
import { MAX_SCHEDULE_CHANGES } from '#shared/utils/engine'
import { EngineService } from '../../services'

const bodySchema = z.object({
  today: isoDateSchema,
  changes: z.array(proposedChangeSchema).min(1).max(MAX_SCHEDULE_CHANGES),
  fingerprint: z.string().min(1).max(64),
  /** Direct granular edit ("put it on Saturday anyway"): hard rules only. */
  direct: z.boolean().optional()
})

// Applies an option from /api/agenda/propose in one transaction (02-services.md).
export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  const res = await EngineService.scheduleAgenda(profileId, b.today, b.changes, b.fingerprint, b.direct === true)
  if (!res.ok) {
    return res.index !== undefined
      ? failAt(event, errorStatus(res.error), res.error, res.index)
      : fail(event, res.error === 'agenda_changed' ? 409 : errorStatus(res.error), res.error)
  }
  return ok(res.data)
})
