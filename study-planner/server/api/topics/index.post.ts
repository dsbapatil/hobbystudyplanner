import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { TopicService } from '../../services'

const bodySchema = z.object({ subject: z.string().trim().min(1).max(64), name: z.string().trim().min(1).max(200) }).strict()

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const res = await TopicService.addTopic(profileId, await parseBody(event, bodySchema))
  if (!res.ok) return fail(event, errorStatus(res.error), res.error)
  return ok({ topic: res.data })
})
