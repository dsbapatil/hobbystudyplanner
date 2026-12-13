import { z } from 'zod'
import { errorStatus, resolveNewItem } from '#shared/utils/changes'
import { defaultNewItemMinutes } from '#shared/utils/exam-plan'
import { clampItemMinutes } from '#shared/utils/workload'

const bodySchema = z.object({
  today: isoDateSchema,
  scheduledDate: isoDateSchema,
  subject: z.string().trim().min(1).max(64),
  category: z.enum(['homework', 'next_day_prep', 'exam_prep']),
  topicOrSection: z.string().trim().min(1).max(200),
  examId: z.number().int().positive().nullish(),
  notes: z.string().max(4000).optional(),
  estMinutes: z.number().int().optional()
})

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  const snapshot = await loadSnapshot(profileId, b.today)

  const r = resolveNewItem(
    { date: b.scheduledDate, subject: b.subject, category: b.category, examId: b.examId },
    snapshot
  )
  if (!r.ok) return fail(event, errorStatus(r.error), r.error)

  const rows = await insertItemQuery(useDb(), profileId, {
    date: b.scheduledDate,
    subject: r.subject,
    category: b.category,
    topicOrSection: b.topicOrSection,
    examId: r.examId,
    notes: b.notes ?? '',
    estMinutes: b.estMinutes != null ? clampItemMinutes(b.estMinutes) : defaultNewItemMinutes(b.topicOrSection, b.scheduledDate, snapshot)
  })
  return ok({ item: mapItem(rows[0]!) })
})
