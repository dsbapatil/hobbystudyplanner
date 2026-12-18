import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { CalendarService } from '../../services'

// Remark only. Day type and session go through /api/agenda/propose -> /schedule.
const bodySchema = z.object({ today: isoDateSchema, startDate: isoDateSchema, endDate: isoDateSchema, remark: z.string().trim().max(240) }).strict()

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { today, startDate, endDate, remark } = await parseBody(event, bodySchema)
  const res = await CalendarService.setDayRemark(profileId, today, startDate, endDate, remark)
  if (!res.ok) return fail(event, errorStatus(res.error), res.error)
  return ok(res.data)
})
