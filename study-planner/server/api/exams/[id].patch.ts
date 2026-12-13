import { z } from 'zod'

const bodySchema = z
  .object({
    today: isoDateSchema,
    title: z.string().trim().min(1).max(128).optional(),
    subject: z.string().trim().min(1).max(64).optional(),
    examDate: isoDateSchema.optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional()
  })
  .refine((b) => b.title || b.subject || b.examDate || b.color, { message: 'nothing_to_update' })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const id = parseId(event)
  const b = await parseBody(event, bodySchema)
  const sql = useDb()

  // Also keeps the items' subject in step with the exam.
  const [updatedExam] = await sql.transaction((txn) => updateExamQueries(txn, profileId, id, b))
  if (!updatedExam || updatedExam.length === 0) return fail(event, 404, 'not_found')
  const exam = mapExam(updatedExam[0]!)

  // Unfinished prep that now sits on/after the (earlier) exam date needs a reshuffle.
  const rows = await sql`SELECT id FROM study_items
    WHERE exam_id = ${id} AND profile_id = ${profileId} AND status = 'pending' AND scheduled_date >= ${exam.examDate}::date ORDER BY id`
  return ok({ exam, overdueItemIds: rows.map((r) => Number(r.id)) })
})
