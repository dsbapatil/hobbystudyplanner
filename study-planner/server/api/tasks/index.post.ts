import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { MAX_NOTE_CHARS } from '#shared/utils/notes'
import { AgendaService } from '../../services'

// Granular task creation: checks hard rules only (02-services.md §3-4).
const bodySchema = z
  .object({
    today: isoDateSchema,
    date: isoDateSchema,
    subject: z.string().trim().min(1).max(64),
    kind: z.enum(['homework', 'vocab', 'exam_prep', 'revision']),
    language: z.string().trim().min(1).max(64).nullable().optional(),
    topicOrSection: z.string().trim().min(1).max(200),
    examId: z.number().int().positive().nullable().optional(),
    description: z.string().max(500).optional(),
    notes: z.string().max(MAX_NOTE_CHARS).optional()
  })
  .strict()

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { today, ...input } = await parseBody(event, bodySchema)
  const res = await AgendaService.addTask(profileId, today, input)
  if (!res.ok) return fail(event, errorStatus(res.error), res.error)
  return ok(res.data)
})
