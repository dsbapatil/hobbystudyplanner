import { z } from 'zod'
import { errorStatus, resolveItemPatch } from '#shared/utils/changes'
import { isDayComplete } from '#shared/utils/rules'

const bodySchema = z
  .object({
    today: isoDateSchema,
    status: z.enum(['pending', 'done', 'spillover']).optional(),
    scheduledDate: isoDateSchema.optional(),
    topicOrSection: z.string().trim().min(1).max(200).optional(),
    notes: z.string().max(4000).optional(),
    subject: z.string().trim().min(1).max(64).optional(),
    category: z.enum(['homework', 'next_day_prep', 'exam_prep']).optional(),
    examId: z.number().int().positive().nullable().optional(),
    overrideCap: z.boolean().optional()
  })
  .refine(
    (b) =>
      b.status !== undefined || b.scheduledDate !== undefined || b.topicOrSection !== undefined || b.notes !== undefined ||
      b.subject !== undefined || b.category !== undefined || b.examId !== undefined,
    { message: 'nothing_to_update' }
  )

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const { today, overrideCap, ...patch } = await parseBody(event, bodySchema)
  const snapshot = await loadSnapshot(profileId, today)
  const item = snapshot.items.find((i) => i.id === id)
  if (!item) return fail(event, 404, 'not_found')

  // Category, exam link, date and cap rules live in shared/utils/changes.ts (also used by /api/changes/apply).
  const r = resolveItemPatch(item, patch, snapshot, { overrideCap })
  if (!r.ok) return fail(event, errorStatus(r.error), r.error)

  const rows = await updateItemQuery(useDb(), profileId, r.next)
  const updated = mapItem(rows[0]!)
  const items = snapshot.items.map((i) => (i.id === id ? updated : i))
  const dayCompleted = updated.status === 'done' && isDayComplete(updated.scheduledDate, items)
  return ok({ item: updated, dayCompleted })
})
