export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const rows = await useDb()`SELECT id, name FROM student_profile WHERE id = ${profileId}`
  if (rows.length === 0) return fail(event, 401, 'pin_required')
  return ok({ id: Number(rows[0]!.id), name: rows[0]!.name as string })
})
