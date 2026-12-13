export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const [deleted, exam] = await useDb().transaction((txn) => deleteExamQueries(txn, profileId, id))
  if (!exam || exam.length === 0) return fail(event, 404, 'not_found')
  return ok({ deletedId: id, deletedItemCount: deleted!.length })
})
