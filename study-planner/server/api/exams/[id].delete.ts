export default defineApiHandler(async (event) => {
  const id = parseId(event)
  // Unfinished items go with the exam; done items stay (history/streak) and are detached via ON DELETE SET NULL.
  const [deleted, exam] = await useDb().transaction((txn) => [
    txn`DELETE FROM study_items WHERE exam_id = ${id} AND status <> 'done' RETURNING id`,
    txn`DELETE FROM exams WHERE id = ${id} RETURNING id`
  ])
  if (!exam || exam.length === 0) return fail(event, 404, 'not_found')
  return ok({ deletedId: id, deletedItemCount: deleted!.length })
})
