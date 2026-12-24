import type { DayType, IsoDate, StudyItem, StudySession, TaskKind } from '#shared/types/planner'
import { defaultDayType } from '#shared/utils/rules'
import { clampItemMinutes, DEFAULT_ITEM_MINUTES, VOCAB_TITLES } from '#shared/utils/workload'
import type { ChangeStep, TopicNote } from '#shared/utils/changes'
import type { NeonQueryFunctionInTransaction } from '@neondatabase/serverless'

/** The query function handed to `sql.transaction((txn) => ...)`. */
type Txn = NeonQueryFunctionInTransaction<false, false>

// SQL builders shared by the single-entity routes and `applySteps` (POST /api/agenda/schedule).
// Each returns lazy queries to run inside `sql.transaction((txn) => [...])`, so callers decide what is atomic.
// NOTE: DATE columns are cast ::text on the way out.

export function insertItemQuery(
  txn: Txn,
  profileId: number,
  i: { date: IsoDate; subject: string; kind: TaskKind; language?: string | null; topicOrSection: string; examId: number | null; description?: string; notes: string; estMinutes?: number }
) {
  return txn`INSERT INTO study_items (profile_id, scheduled_date, subject, kind, language, topic_or_section, status, exam_id, description, notes, est_minutes)
    VALUES (${profileId}, ${i.date}::date, ${i.subject}, ${i.kind}, ${i.language ?? null}, ${i.topicOrSection}, 'pending', ${i.examId}, ${i.description ?? ''}, ${i.notes}, ${clampItemMinutes(i.estMinutes ?? DEFAULT_ITEM_MINUTES)})
    RETURNING id, scheduled_date::text AS scheduled_date, subject, kind, language, topic_or_section, topic_id, status, exam_id, description, notes, est_minutes`
}

export function updateItemQuery(txn: Txn, profileId: number, i: StudyItem) {
  return txn`UPDATE study_items SET status = ${i.status}, scheduled_date = ${i.scheduledDate}::date, topic_or_section = ${i.topicOrSection},
      description = ${i.description ?? ''}, notes = ${i.notes}, subject = ${i.subject}, kind = ${i.kind}, language = ${i.language ?? null}, exam_id = ${i.examId}
    WHERE id = ${i.id} AND profile_id = ${profileId}
    RETURNING id, scheduled_date::text AS scheduled_date, subject, kind, language, topic_or_section, topic_id, status, exam_id, description, notes, est_minutes`
}

export const deleteItemQuery = (txn: Txn, profileId: number, id: number) =>
  txn`DELETE FROM study_items WHERE id = ${id} AND profile_id = ${profileId} RETURNING id`

/** [update exam, keep items' subject in step]. Missing fields keep their value. */
export function updateExamQueries(
  txn: Txn,
  profileId: number,
  id: number,
  p: { title?: string; subject?: string; examDate?: IsoDate; color?: string }
) {
  return [
    txn`UPDATE exams SET title = COALESCE(${p.title ?? null}, title), subject = COALESCE(${p.subject ?? null}, subject),
          exam_date = COALESCE(${p.examDate ?? null}::date, exam_date), color = COALESCE(${p.color ?? null}, color)
        WHERE id = ${id} AND profile_id = ${profileId}
        RETURNING id, subject, title, exam_date::text AS exam_date, color`,
    txn`UPDATE study_items SET subject = ${p.subject ?? null} WHERE exam_id = ${id} AND profile_id = ${profileId} AND ${p.subject ?? null}::text IS NOT NULL`
  ]
}

/** Replaces an exam's unfinished exam_prep tasks with the newly planned ordered topics (done items, revision and vocab practice stay). */
export function setExamScopeQueries(
  txn: Txn,
  profileId: number,
  examId: number,
  subject: string,
  items: Array<{ date: IsoDate; kind: TaskKind; topicOrSection: string; estMinutes: number }>
) {
  const del = txn`DELETE FROM study_items WHERE exam_id = ${examId} AND profile_id = ${profileId} AND kind = 'exam_prep' AND status <> 'done'
    AND btrim(topic_or_section) <> ALL(${Object.values(VOCAB_TITLES)}::text[])`
  if (items.length === 0) return [del]
  return [
    del,
    txn`INSERT INTO study_items (profile_id, scheduled_date, subject, kind, language, topic_or_section, status, exam_id, description, notes, est_minutes)
        SELECT ${profileId}::int, t.d, ${subject}, t.kind, NULL, t.topic, 'pending', ${examId}, '', '', t.m
        FROM unnest(${items.map((i) => i.date)}::date[], ${items.map((i) => i.kind)}::varchar[], ${items.map((i) => i.topicOrSection)}::text[], ${items.map((i) => i.estMinutes)}::int[]) AS t(d, kind, topic, m)`
  ]
}

/** Unfinished items go with the exam; done items stay (history/streak) and are detached via ON DELETE SET NULL. */
export function deleteExamQueries(txn: Txn, profileId: number, id: number) {
  return [
    txn`DELETE FROM study_items WHERE exam_id = ${id} AND profile_id = ${profileId} AND status <> 'done' RETURNING id`,
    txn`DELETE FROM exams WHERE id = ${id} AND profile_id = ${profileId} RETURNING id`
  ]
}

/** Upserts calendar day overrides (day_type, session, remark). */
export function setDayQueries(
  txn: Txn,
  profileId: number,
  dates: IsoDate[],
  dayType: DayType | undefined,
  session: StudySession | undefined,
  remark?: string
) {
  const dayTypes = dates.map((d) => dayType ?? defaultDayType(d))
  const sessions = dates.map((_, i) => (dayTypes[i] === 'rest' ? 'normal' : (session ?? 'normal')))
  const remarks = dates.map(() => remark ?? '')
  const updateDayType = dayType !== undefined
  const updateSession = session !== undefined || dayType === 'rest'
  const updateRemark = remark !== undefined
  return [
    txn`INSERT INTO calendar_days (profile_id, date, day_type, session, remark)
        SELECT ${profileId}::int, d, dt, s, r
        FROM unnest(${dates}::date[], ${dayTypes}::varchar[], ${sessions}::varchar[], ${remarks}::varchar[]) AS t(d, dt, s, r)
        ON CONFLICT (profile_id, date) DO UPDATE SET
          day_type = CASE WHEN ${updateDayType} THEN EXCLUDED.day_type ELSE calendar_days.day_type END,
          session = CASE WHEN ${updateSession} THEN EXCLUDED.session ELSE calendar_days.session END,
          remark = CASE WHEN ${updateRemark} THEN EXCLUDED.remark ELSE calendar_days.remark END
        RETURNING date::text AS date`
  ]
}

/**
 * A revision task has no topic: its note is its own (see withOwnRevisionNotes in shared/utils/notes.ts). Older rows were linked
 * to one topic shared by every revision of the subject; they take a copy of its note, the one the student saw. Run it BEFORE
 * the writes, so it cannot overwrite them; the sync runs it again for a task that just became a revision.
 */
export const detachRevisionsQuery = (txn: Txn, profileId: number) =>
  txn`UPDATE study_items s SET topic_id = NULL, notes = CASE WHEN btrim(t.study_note) <> '' THEN t.study_note ELSE s.notes END
      FROM topics t
      WHERE s.profile_id = ${profileId} AND s.kind = 'revision' AND t.id = s.topic_id`

const topicNoteQueries = (txn: Txn, profileId: number, tn?: TopicNote) =>
  tn ? [txn`UPDATE topics SET study_note = ${tn.note} WHERE id = ${tn.topicId} AND profile_id = ${profileId}`] : []

/**
 * Keeps topics, study_items.topic_id and exam_topics in step with the items' (subject, topic_or_section, exam_id).
 * Append AFTER the writes, in the same transaction. Idempotent; the order of the queries matters.
 */
export function syncTopicQueries(txn: Txn, profileId: number) {
  return [
    detachRevisionsQuery(txn, profileId),
    // A renamed task takes its note along. The only task of a topic that gets a name nobody else uses: rename the topic itself.
    txn`UPDATE topics t SET subject = s.subject, name = s.topic_or_section
        FROM study_items s
        WHERE t.profile_id = ${profileId} AND s.topic_id = t.id AND s.kind <> 'revision'
          AND (lower(t.subject) <> lower(s.subject) OR lower(t.name) <> lower(s.topic_or_section))
          AND NOT EXISTS (SELECT 1 FROM study_items o WHERE o.topic_id = t.id AND o.id <> s.id)
          AND NOT EXISTS (
            SELECT 1 FROM study_items o
            WHERE o.profile_id = ${profileId} AND o.id <> s.id AND o.kind <> 'revision'
              AND lower(o.subject) = lower(s.subject) AND lower(o.topic_or_section) = lower(s.topic_or_section)
          )
          AND NOT EXISTS (
            SELECT 1 FROM topics x
            WHERE x.profile_id = ${profileId} AND lower(x.subject) = lower(s.subject) AND lower(x.name) = lower(s.topic_or_section)
          )`,
    txn`INSERT INTO topics (profile_id, subject, name)
        SELECT DISTINCT ON (s.profile_id, lower(s.subject), lower(s.topic_or_section)) s.profile_id, s.subject, s.topic_or_section
        FROM study_items s
        WHERE s.profile_id = ${profileId} AND s.kind <> 'revision' AND NOT EXISTS (
          SELECT 1 FROM topics t
          WHERE t.profile_id = s.profile_id AND lower(t.subject) = lower(s.subject) AND lower(t.name) = lower(s.topic_or_section)
        )
        ORDER BY s.profile_id, lower(s.subject), lower(s.topic_or_section), s.id
        ON CONFLICT DO NOTHING`,
    // Other tasks still use the old topic, or the new one exists: copy the note, but never over another one.
    txn`UPDATE topics n SET study_note = o.study_note
        FROM study_items s, topics o
        WHERE s.profile_id = ${profileId} AND n.profile_id = s.profile_id AND o.id = s.topic_id AND n.id <> o.id AND s.kind <> 'revision'
          AND lower(n.subject) = lower(s.subject) AND lower(n.name) = lower(s.topic_or_section)
          AND btrim(n.study_note) = '' AND btrim(o.study_note) <> ''`,
    txn`UPDATE study_items s SET topic_id = t.id
        FROM topics t
        WHERE s.profile_id = ${profileId} AND t.profile_id = s.profile_id AND s.kind <> 'revision'
          AND lower(t.subject) = lower(s.subject) AND lower(t.name) = lower(s.topic_or_section)
          AND s.topic_id IS DISTINCT FROM t.id`,
    txn`INSERT INTO exam_topics (exam_id, topic_id)
        SELECT DISTINCT s.exam_id, s.topic_id
        FROM study_items s
        WHERE s.profile_id = ${profileId} AND s.exam_id IS NOT NULL AND s.topic_id IS NOT NULL
        ON CONFLICT DO NOTHING`
  ]
}

/** [profile list (when given), exams, items, topics]; case-insensitive match on `from`. Follow with syncTopicQueries. */
export function renameSubjectQueries(txn: Txn, profileId: number, from: string, to: string, subjects?: string[]) {
  return [
    subjects
      ? txn`UPDATE student_profile SET subjects = ${subjects}::text[] WHERE id = ${profileId} RETURNING subjects`
      : txn`SELECT 1 WHERE false`,
    txn`UPDATE exams SET subject = ${to} WHERE profile_id = ${profileId} AND lower(subject) = lower(${from}) RETURNING id`,
    txn`UPDATE study_items SET subject = ${to} WHERE profile_id = ${profileId} AND lower(subject) = lower(${from}) RETURNING id`,
    // A topic that already exists under `to` is left alone: the sync re-points the items to that row.
    txn`UPDATE topics t SET subject = ${to}
        WHERE t.profile_id = ${profileId} AND lower(t.subject) = lower(${from}) AND NOT EXISTS (
          SELECT 1 FROM topics o
          WHERE o.profile_id = t.profile_id AND o.id <> t.id AND lower(o.subject) = lower(${to}) AND lower(o.name) = lower(t.name)
        )`
  ]
}

/** Writes planned steps and keeps topics in step, all in one transaction. */
export async function applySteps(profileId: number, steps: ChangeStep[]): Promise<void> {
  await useDb().transaction((txn) => [
    detachRevisionsQuery(txn, profileId),
    ...steps.flatMap((step) => queriesForStep(txn, profileId, step)),
    ...syncTopicQueries(txn, profileId)
  ])
}

/** Every query needed for one planned change, in order. */
export function queriesForStep(txn: Txn, profileId: number, step: ChangeStep) {
  switch (step.kind) {
    case 'insert_item':
      return [insertItemQuery(txn, profileId, step.item), ...topicNoteQueries(txn, profileId, step.topicNote)]
    case 'update_item':
      return [updateItemQuery(txn, profileId, step.item), ...topicNoteQueries(txn, profileId, step.topicNote)]
    case 'delete_item':
      return [deleteItemQuery(txn, profileId, step.id)]
    case 'insert_exam':
      return [txn`WITH e AS (
          INSERT INTO exams (profile_id, subject, title, exam_date, color)
          VALUES (${profileId}, ${step.exam.subject}, ${step.exam.title}, ${step.exam.examDate}::date, ${step.exam.color})
          RETURNING id
        )
        INSERT INTO study_items (profile_id, scheduled_date, subject, kind, language, topic_or_section, status, exam_id, description, notes, est_minutes)
        SELECT ${profileId}::int, t.d, ${step.exam.subject}, t.kind, NULL, t.topic, 'pending', e.id, '', '', t.m
        FROM e, unnest(${step.items.map((i) => i.date)}::date[], ${step.items.map((i) => i.kind)}::varchar[], ${step.items.map((i) => i.topicOrSection)}::text[], ${step.items.map((i) => i.estMinutes)}::int[]) AS t(d, kind, topic, m)`]
    case 'update_exam':
      return updateExamQueries(txn, profileId, step.exam.id, {
        title: step.exam.title,
        subject: step.exam.subject,
        examDate: step.exam.examDate,
        color: step.exam.color
      })
    case 'set_exam_scope':
      return setExamScopeQueries(txn, profileId, step.examId, step.subject, step.items)
    case 'delete_exam':
      return deleteExamQueries(txn, profileId, step.id)
    case 'set_day':
      return setDayQueries(txn, profileId, step.dates, step.dayType, step.session, step.remark)
    case 'rename_subject':
      return renameSubjectQueries(txn, profileId, step.from, step.to, step.subjects)
    case 'add_commitment':
      return [txn`INSERT INTO commitments (profile_id, name, minutes, weekday, date) VALUES (${profileId}, ${step.commitment.name}, ${step.commitment.minutes}, ${step.commitment.weekday}, ${step.commitment.date}::date)`]
    case 'set_constraints':
      return [txn`UPDATE student_profile SET settings = COALESCE(settings, '{}'::jsonb) || ${JSON.stringify(step.constraints)}::jsonb WHERE id = ${profileId}`]
    case 'delete_commitment':
      return [txn`DELETE FROM commitments WHERE id = ${step.id} AND profile_id = ${profileId}`]
    case 'add_rule':
      return [txn`INSERT INTO agenda_rules (profile_id, action, condition, remark) VALUES (${profileId}, ${step.rule.action}, ${step.rule.condition}, ${step.rule.remark})`]
    case 'delete_rule':
      return [txn`DELETE FROM agenda_rules WHERE id = ${step.id} AND profile_id = ${profileId}`]
  }
}
