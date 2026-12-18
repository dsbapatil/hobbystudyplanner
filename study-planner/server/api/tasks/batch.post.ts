import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { AgendaService } from '../../services'

const taskSchema = z
  .object({
    date: isoDateSchema,
    subject: z.string().trim().min(1).max(64),
    kind: z.enum(['homework', 'vocab', 'exam_prep', 'revision']),
    language: z.string().trim().min(1).max(64).nullable().optional(),
    topicOrSection: z.string().trim().min(1).max(200),
    examId: z.number().int().positive().nullable().optional(),
    description: z.string().max(500).optional(),
    notes: z.string().max(4000).optional()
  })
  .strict()
const bodySchema = z.object({ today: isoDateSchema, tasks: z.array(taskSchema).min(1).max(50) }).strict()

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { today, tasks } = await parseBody(event, bodySchema)
  const res = await AgendaService.addTasks(profileId, today, tasks)
  if (!res.ok) return fail(event, errorStatus(res.error), res.error)
  return ok(res.data)
})
