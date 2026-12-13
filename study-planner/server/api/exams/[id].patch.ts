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
  const id = parseId(event)
  const b = await parseBody(event, bodySchema)
  const sql = useDb()

  const [updatedExam] = await sql.transaction((txn) => [
    txn`UPDATE exams SET title = COALESCE(${b.title ?? null}, title), subject = COALESCE(${b.subject ?? null}, subject),
          exam_date = COALESCE(${b.examDate ?? null}::date, exam_date), color = COALESCE(${b.color ?? null}, color)
        WHERE id = ${id}
        RETURNING id, subject, title, exam_date::text AS exam_date, color`,
    // Keep the items' subject in step with the exam.
    txn`UPDATE study_items SET subject = ${b.subject ?? null} WHERE exam_id = ${id} AND ${b.subject ?? null}::text IS NOT NULL`
  ])
  if (!updatedExam || updatedExam.length === 0) return fail(event, 404, 'not_found')
  const exam = mapExam(updatedExam[0]!)

  // Unfinished prep that now sits on/after the (earlier) exam date needs a reshuffle.
  const rows = await sql`SELECT id FROM study_items
    WHERE exam_id = ${id} AND status = 'pending' AND scheduled_date >= ${exam.examDate}::date ORDER BY id`
  return ok({ exam, overdueItemIds: rows.map((r) => Number(r.id)) })
})
