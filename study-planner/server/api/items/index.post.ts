import { z } from 'zod'
import { checkPlacement } from '#shared/utils/rules'

const bodySchema = z.object({
  today: isoDateSchema,
  scheduledDate: isoDateSchema,
  subject: z.string().trim().min(1).max(64),
  category: z.enum(['homework', 'next_day_prep', 'exam_prep']),
  topicOrSection: z.string().trim().min(1).max(200),
  examId: z.number().int().positive().nullish(),
  notes: z.string().max(4000).optional(),
  /** Explicit student choice in the "no room before the exam" case only (owner decision 5). */
  overrideCap: z.boolean().optional()
})

export default defineApiHandler(async (event) => {
  const b = await parseBody(event, bodySchema)
  const snapshot = await loadSnapshot(b.today)
  const examId = b.category === 'exam_prep' ? (b.examId ?? null) : null

  const check = checkPlacement({ category: b.category, examId }, b.scheduledDate, snapshot)
  const capOverride = !check.ok && check.error === 'day_full' && b.category === 'exam_prep' && b.overrideCap === true
  if (!check.ok && !capOverride) return fail(event, check.error === 'exam_missing' ? 404 : 409, check.error!)

  const exam = examId == null ? undefined : snapshot.exams.find((e) => e.id === examId)
  const rows = await useDb()`
    INSERT INTO study_items (scheduled_date, subject, category, topic_or_section, status, exam_id, notes)
    VALUES (${b.scheduledDate}::date, ${exam?.subject ?? b.subject}, ${b.category}, ${b.topicOrSection}, 'pending', ${examId}, ${b.notes ?? ''})
    RETURNING id, scheduled_date::text AS scheduled_date, subject, category, topic_or_section, status, exam_id, notes`
  return ok({ item: mapItem(rows[0]!) })
})
