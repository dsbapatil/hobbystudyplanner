import { z } from 'zod'
import { resolveItemPatch } from '#shared/utils/changes'
import { sanitizeDraft } from '#shared/utils/surface'
import { clampItemMinutes, DEFAULT_ITEM_MINUTES } from '#shared/utils/workload'

const bodySchema = z.object({
  today: isoDateSchema,
  subject: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(128),
  examDate: isoDateSchema,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  /** Existing exam prep that moves off this exam's revision day (re-validated here). */
  moves: z.array(z.object({ itemId: z.number().int().positive(), toDate: isoDateSchema })).max(20).optional(),
  items: z
    .array(
      z.object({
        topicOrSection: z.string().trim().min(1).max(200),
        scheduledDate: isoDateSchema.nullable(),
        estMinutes: z.number().optional()
      })
    )
    .max(200)
})

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  if (b.examDate < b.today) return fail(event, 409, 'exam_in_past')
  const snapshot = await loadSnapshot(profileId, b.today)

  // Re-validate every date against the rules (day types, deadline); invalid ones are dropped, not saved.
  const clean = sanitizeDraft({ subject: b.subject, title: b.title, examDate: b.examDate, items: b.items }, snapshot)
  const kept = clean.items
    .filter((i) => i.scheduledDate)
    .map((i) => ({ ...i, estMinutes: clampItemMinutes(i.estMinutes ?? DEFAULT_ITEM_MINUTES) }))
  const droppedTopics = clean.items.filter((i) => !i.scheduledDate).map((i) => i.topicOrSection)
  const color = b.color ?? colorForSubject(b.subject)

  // Moves must obey the same rules as any edit (exam prep only, strictly before its own exam, not in the past).
  const moves: { id: number; date: string }[] = []
  for (const m of b.moves ?? []) {
    const item = snapshot.items.find((i) => i.id === m.itemId)
    if (!item || item.category !== 'exam_prep' || item.status !== 'pending') continue
    if (resolveItemPatch(item, { scheduledDate: m.toDate }, snapshot).ok) moves.push({ id: item.id, date: m.toDate })
  }

  // One statement = atomic: exam + all its items, or nothing.
  const rows = await useDb()`
    WITH e AS (
      INSERT INTO exams (profile_id, subject, title, exam_date, color)
      VALUES (${profileId}, ${b.subject}, ${b.title}, ${b.examDate}::date, ${color})
      RETURNING id, subject, title, exam_date, color
    ), m AS (
      UPDATE study_items SET scheduled_date = t.d
      FROM unnest(${moves.map((x) => x.id)}::int[], ${moves.map((x) => x.date)}::date[]) AS t(id, d)
      WHERE study_items.id = t.id AND study_items.profile_id = ${profileId}
      RETURNING study_items.id
    ), i AS (
      INSERT INTO study_items (profile_id, scheduled_date, subject, category, topic_or_section, status, exam_id, est_minutes)
      SELECT ${profileId}::int, t.d, ${b.subject}, 'exam_prep', t.topic, 'pending', e.id, t.m
      FROM e, unnest(${kept.map((k) => k.scheduledDate)}::date[], ${kept.map((k) => k.topicOrSection)}::text[], ${kept.map((k) => k.estMinutes)}::int[]) AS t(d, topic, m)
      RETURNING id, scheduled_date, subject, category, topic_or_section, status, exam_id, notes, est_minutes
    )
    SELECT e.id AS e_id, e.subject AS e_subject, e.title AS e_title, e.exam_date::text AS e_exam_date, e.color AS e_color,
           i.id, i.scheduled_date::text AS scheduled_date, i.subject, i.category, i.topic_or_section, i.status, i.exam_id, i.notes, i.est_minutes
    FROM e LEFT JOIN i ON true
    ORDER BY i.scheduled_date, i.id`
  const first = rows[0]!
  const exam = mapExam({ id: first.e_id, subject: first.e_subject, title: first.e_title, exam_date: first.e_exam_date, color: first.e_color })
  const createdItems = rows.filter((r) => r.id != null).map(mapItem)
  return ok({ exam, createdItems, droppedTopics })
})
