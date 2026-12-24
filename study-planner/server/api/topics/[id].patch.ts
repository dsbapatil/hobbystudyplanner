import { z } from 'zod'
import { MAX_NOTE_CHARS } from '#shared/utils/notes'
import { TopicService } from '../../services'

const bodySchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    studyNote: z.string().max(MAX_NOTE_CHARS).optional()
  })
  .strict()
  .refine((b) => b.name !== undefined || b.studyNote !== undefined, { message: 'nothing_to_update' })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const patch = await parseBody(event, bodySchema)
  const res = await TopicService.updateTopic(profileId, id, patch)
  if (!res.ok) return fail(event, res.error === 'not_found' ? 404 : res.error === 'duplicate_topic' ? 409 : 400, res.error)
  return ok({ topic: res.data })
})
