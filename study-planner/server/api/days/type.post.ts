import { z } from 'zod'
import { dateRange } from '#shared/utils/dates'

const bodySchema = z
  .object({
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    dayType: z.enum(['school', 'weekend', 'vacation']).optional(),
    maxSlots: z.number().int().min(0).max(20).optional()
  })
  .refine((b) => b.dayType !== undefined || b.maxSlots !== undefined, { message: 'nothing_to_update' })
  .refine((b) => b.endDate >= b.startDate, { message: 'range' })
  .refine((b) => dateRange(b.startDate, b.endDate).length <= 366, { message: 'range_too_long' })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  const dates = dateRange(b.startDate, b.endDate)

  // Upsert the overrides and (for vacation) park the homework + prep that can no longer happen there, atomically.
  const [updated, parked] = await useDb().transaction((txn) => setDayQueries(txn, profileId, dates, b.dayType, b.maxSlots))
  return ok({ updatedDates: updated!.map((r) => r.date as string).sort(), parkedItemIds: parked!.map((r) => Number(r.id)) })
})
