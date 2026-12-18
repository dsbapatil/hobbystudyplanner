import { z } from 'zod'
import { TopicService } from '../../services'

const querySchema = z.object({
  subject: z.string().trim().min(1).max(64).optional()
})

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { subject } = parseQuery(event, querySchema)
  const res = await TopicService.listTopics(profileId, subject)
  if (!res.ok) return fail(event, 400, res.error)
  return ok({ topics: res.data })
})
