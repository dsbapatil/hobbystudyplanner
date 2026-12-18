import { z } from 'zod'
import { errorStatus, planChanges } from '#shared/utils/changes'
import { isDayComplete } from '#shared/utils/rules'

// Only ticking done/undone, parking and notes. Anything else that changes a task goes through
// /api/agenda/propose -> /api/agenda/schedule, so it cannot skip the planning rules.
const bodySchema = z
  .object({
    today: isoDateSchema,
    status: z.enum(['pending', 'done', 'spillover']).optional(),
    notes: z.string().max(4000).optional()
  })
  .strict()
  .refine((b) => b.status !== undefined || b.notes !== undefined, { message: 'nothing_to_update' })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const { today, ...patch } = await parseBody(event, bodySchema)
  const snapshot = await loadSnapshot(profileId, today)
  const item = snapshot.items.find((i) => i.id === id)
  if (!item) return fail(event, 404, 'not_found')

  // checkRules: taking a task off the parked list puts it back on a day, so the student's own rules apply.
  const plan = planChanges([{ op: 'update_item', summary: '', itemId: id, patch }], snapshot, { checkRules: true })
  if (!plan.ok) return fail(event, errorStatus(plan.error), plan.error)

  const next = plan.snapshot.items.find((i) => i.id === id)!
  const [rows] = await useDb().transaction((txn) => [updateItemQuery(txn, profileId, next)])
  const updated = mapItem(rows![0]!)
  const items = snapshot.items.map((i) => (i.id === id ? updated : i))
  const dayCompleted = updated.status === 'done' && isDayComplete(updated.scheduledDate, items)
  return ok({ item: updated, dayCompleted })
})
