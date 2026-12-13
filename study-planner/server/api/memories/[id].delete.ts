export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const deleted = await deleteMemory(profileId, id)
  if (!deleted) return fail(event, 404, 'not_found')
  return ok({ deletedId: id })
})
