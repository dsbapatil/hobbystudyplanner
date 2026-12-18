import { z } from 'zod'
import { checkExamPlanRules } from '#shared/utils/hand-edit'

const bodySchema = z.object({
  today: isoDateSchema,
  subject: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(128),
  examDate: isoDateSchema,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  /** The student saw that this breaks one of their own rules and said "do it anyway". */
  override: z.boolean().optional(),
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

  // Dates are re-validated against the planning rules (invalid ones are dropped, not saved), moves must obey the
  // same rules as any edit, and the student's own `never` rules need an explicit yes.
  const check = checkExamPlanRules({ subject: b.subject, title: b.title, examDate: b.examDate, items: b.items, moves: b.moves }, snapshot)
  if (check.itemIds.length > 0 && !b.override) return fail(event, 409, 'needs_override')
  const { kept, droppedTopics, moves } = check
  const pin = new Set(check.itemIds)
  const color = b.color ?? colorForSubject(b.subject)

  // One statement = atomic: exam + all its items, or nothing.
  // The topic sync runs as later statements: data-modifying CTEs cannot see each other's rows.
  const [rows] = await useDb().transaction((txn) => [txn`
    WITH e AS (
      INSERT INTO exams (profile_id, subject, title, exam_date, color)
      VALUES (${profileId}, ${b.subject}, ${b.title}, ${b.examDate}::date, ${color})
      RETURNING id, subject, title, exam_date, color
    ), m AS (
      UPDATE study_items SET scheduled_date = t.d, pinned = study_items.pinned OR t.pin
      FROM unnest(${moves.map((x) => x.id)}::int[], ${moves.map((x) => x.date)}::date[], ${moves.map((x) => pin.has(x.id))}::boolean[]) AS t(id, d, pin)
      WHERE study_items.id = t.id AND study_items.profile_id = ${profileId}
      RETURNING study_items.id
    ), i AS (
      INSERT INTO study_items (profile_id, scheduled_date, subject, category, topic_or_section, status, exam_id, est_minutes, pinned)
      SELECT ${profileId}::int, t.d, ${b.subject}, 'exam_prep', t.topic, 'pending', e.id, t.m, t.pin
      FROM e, unnest(${kept.map((k) => k.scheduledDate)}::date[], ${kept.map((k) => k.topicOrSection)}::text[], ${kept.map((k) => k.estMinutes)}::int[], ${kept.map((_, n) => pin.has(-(n + 1)))}::boolean[]) AS t(d, topic, m, pin)
      RETURNING id, scheduled_date, subject, category, topic_or_section, status, exam_id, notes, est_minutes, pinned
    )
    SELECT e.id AS e_id, e.subject AS e_subject, e.title AS e_title, e.exam_date::text AS e_exam_date, e.color AS e_color,
           i.id, i.scheduled_date::text AS scheduled_date, i.subject, i.category, i.topic_or_section, i.status, i.exam_id, i.notes, i.est_minutes, i.pinned
    FROM e LEFT JOIN i ON true
    ORDER BY i.scheduled_date, i.id`, ...syncTopicQueries(txn, profileId)])
  const first = rows![0]!
  const exam = mapExam({ id: first.e_id, subject: first.e_subject, title: first.e_title, exam_date: first.e_exam_date, color: first.e_color })
  const createdItems = rows!.filter((r) => r.id != null).map(mapItem)
  return ok({ exam, createdItems, droppedTopics })
})
