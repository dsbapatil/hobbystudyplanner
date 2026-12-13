import { z } from 'zod'
import { checkPlacement, isDayComplete } from '#shared/utils/rules'

const bodySchema = z
  .object({
    today: isoDateSchema,
    status: z.enum(['pending', 'done', 'spillover']).optional(),
    scheduledDate: isoDateSchema.optional(),
    notes: z.string().max(4000).optional(),
    overrideCap: z.boolean().optional()
  })
  .refine((b) => b.status !== undefined || b.scheduledDate !== undefined || b.notes !== undefined, { message: 'nothing_to_update' })

export default defineApiHandler(async (event) => {
  const id = parseId(event)
  const b = await parseBody(event, bodySchema)
  const snapshot = await loadSnapshot(b.today)
  const item = snapshot.items.find((i) => i.id === id)
  if (!item) return fail(event, 404, 'not_found')

  const newStatus = b.status ?? item.status
  const newDate = b.scheduledDate ?? item.scheduledDate
  const newNotes = b.notes ?? item.notes

  if (item.category === 'homework' && newDate !== item.scheduledDate) return fail(event, 409, 'homework_fixed')

  // Anything that (re)takes a slot must pass the shared placement rules.
  const takesSlot = newStatus !== 'spillover'
  if (takesSlot && (newDate !== item.scheduledDate || item.status === 'spillover')) {
    const check = checkPlacement({ category: item.category, examId: item.examId, itemId: item.id }, newDate, snapshot)
    const capOverride = !check.ok && check.error === 'day_full' && item.category === 'exam_prep' && b.overrideCap === true
    if (!check.ok && !capOverride) return fail(event, check.error === 'exam_missing' ? 404 : 409, check.error!)
  }

  const rows = await useDb()`
    UPDATE study_items SET status = ${newStatus}, scheduled_date = ${newDate}::date, notes = ${newNotes} WHERE id = ${id}
    RETURNING id, scheduled_date::text AS scheduled_date, subject, category, topic_or_section, status, exam_id, notes`
  const updated = mapItem(rows[0]!)
  const items = snapshot.items.map((i) => (i.id === id ? updated : i))
  const dayCompleted = updated.status === 'done' && isDayComplete(updated.scheduledDate, items)
  return ok({ item: updated, dayCompleted })
})
