import { TopicService } from '../../services'

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const res = await TopicService.deleteTopic(profileId, id)
  if (!res.ok) return fail(event, 404, res.error)
  return ok({ deletedId: id })
})
