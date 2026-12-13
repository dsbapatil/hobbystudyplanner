export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const rows = await useDb()`DELETE FROM study_items WHERE id = ${id} AND profile_id = ${profileId} RETURNING id`
  if (rows.length === 0) return fail(event, 404, 'not_found')
  return ok({ deletedId: id })
})
