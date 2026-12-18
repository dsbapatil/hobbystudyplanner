import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { ExamService } from '../../services'

// A new exam date goes through /api/agenda/propose -> /schedule.
const bodySchema = z
  .object({
    today: isoDateSchema,
    title: z.string().trim().min(1).max(120).optional(),
    subject: z.string().trim().min(1).max(64).optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional()
  })
  .strict()

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const { today, ...patch } = await parseBody(event, bodySchema)
  const res = await ExamService.updateExam(profileId, today, id, patch)
  if (!res.ok) return fail(event, errorStatus(res.error), res.error)
  return ok(res.data)
})
