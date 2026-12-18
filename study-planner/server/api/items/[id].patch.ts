import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { AgendaService } from '../../services'

// Granular task update (drag date, text edit, status, notes): checks hard rules only (02-services.md).
const bodySchema = z
  .object({
    today: isoDateSchema,
    scheduledDate: isoDateSchema.optional(),
    topicOrSection: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(500).optional(),
    status: z.enum(['pending', 'done', 'spillover']).optional(),
    notes: z.string().max(4000).optional()
  })
  .strict()
  .refine((b) => Object.entries(b).some(([k, v]) => k !== 'today' && v !== undefined), { message: 'nothing_to_update' })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const { today, ...patch } = await parseBody(event, bodySchema)
  const res = await AgendaService.updateTask(profileId, today, id, patch)
  if (!res.ok) return fail(event, errorStatus(res.error), res.error)
  return ok(res.data)
})
