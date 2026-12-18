import { neonStore } from '../../../harness'

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const deleted = await neonStore(useDb()).remove(getRouterParam(event, 'id') ?? '', profileId)
  if (!deleted) return fail(event, 404, 'not_found')
  return ok({ deleted: true })
})
