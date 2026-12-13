export default defineApiHandler(async () => {
  const rows = await useDb()`SELECT id, name FROM student_profile ORDER BY id`
  return ok({ profiles: rows.map((r) => ({ id: Number(r.id), name: r.name as string })) })
})
