import { z } from 'zod'
import { dateRange } from '#shared/utils/dates'

const bodySchema = z
  .object({ startDate: isoDateSchema, endDate: isoDateSchema, dayType: z.enum(['school', 'weekend', 'vacation']) })
  .refine((b) => b.endDate >= b.startDate, { message: 'range' })
  .refine((b) => dateRange(b.startDate, b.endDate).length <= 366, { message: 'range_too_long' })

export default defineApiHandler(async (event) => {
  const b = await parseBody(event, bodySchema)
  const dates = dateRange(b.startDate, b.endDate)
  const sql = useDb()
  const blocksSchoolItems = b.dayType !== 'school'

  // Upsert the overrides and (for weekend/vacation) park the homework + prep that can no longer happen there, atomically.
  const [updated, parked] = await sql.transaction((txn) => [
    txn`INSERT INTO calendar_days (date, day_type)
        SELECT d, ${b.dayType} FROM unnest(${dates}::date[]) AS d
        ON CONFLICT (date) DO UPDATE SET day_type = EXCLUDED.day_type
        RETURNING date::text AS date`,
    blocksSchoolItems
      ? txn`UPDATE study_items SET status = 'spillover'
            WHERE scheduled_date = ANY(${dates}::date[]) AND status = 'pending' AND category IN ('homework', 'next_day_prep')
            RETURNING id`
      : txn`SELECT id FROM study_items WHERE false`
  ])
  return ok({ updatedDates: updated!.map((r) => r.date as string).sort(), parkedItemIds: parked!.map((r) => Number(r.id)) })
})
