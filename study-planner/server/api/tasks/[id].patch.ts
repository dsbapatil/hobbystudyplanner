import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { MAX_STORED_NOTE_CHARS } from '#shared/utils/notes'
import { AgendaService } from '../../services'

// Plain task edit, including a move to another day: hard rules only.
const bodySchema = z
  .object({
    today: isoDateSchema,
    topicOrSection: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(500).optional(),
    status: z.enum(['pending', 'done', 'spillover']).optional(),
    notes: z.string().max(MAX_STORED_NOTE_CHARS).optional(),
    scheduledDate: isoDateSchema.optional(),
    subject: z.string().trim().min(1).max(64).optional(),
    kind: z.enum(['homework', 'vocab', 'exam_prep', 'revision']).optional(),
    language: z.string().trim().min(1).max(64).nullable().optional(),
    examId: z.number().int().positive().nullable().optional()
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
