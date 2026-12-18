import { forgetMemory } from '../../../agent/memory'

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const removed = await forgetMemory(profileId, id)
  if (!removed) return fail(event, 404, 'not_found')
  return ok({ deletedId: id })
})
