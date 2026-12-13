import type { DayType, IsoDate, StudyItem } from '#shared/types/planner'
import { DAILY_SLOT_CAP, defaultDayType } from '#shared/utils/rules'
import { clampItemMinutes, DEFAULT_ITEM_MINUTES } from '#shared/utils/workload'
import type { ChangeStep } from '#shared/utils/changes'
import type { Sql } from './db'

// SQL builders shared by the single-entity routes and POST /api/changes/apply.
// Each returns lazy queries to run inside `sql.transaction((txn) => [...])`, so callers decide what is atomic.
// NOTE: DATE columns are cast ::text on the way out.

export function insertItemQuery(
  txn: Sql,
  profileId: number,
  i: { date: IsoDate; subject: string; category: string; topicOrSection: string; examId: number | null; notes: string; estMinutes?: number }
) {
  return txn`INSERT INTO study_items (profile_id, scheduled_date, subject, category, topic_or_section, status, exam_id, notes, est_minutes)
    VALUES (${profileId}, ${i.date}::date, ${i.subject}, ${i.category}, ${i.topicOrSection}, 'pending', ${i.examId}, ${i.notes}, ${clampItemMinutes(i.estMinutes ?? DEFAULT_ITEM_MINUTES)})
    RETURNING id, scheduled_date::text AS scheduled_date, subject, category, topic_or_section, status, exam_id, notes, est_minutes`
}

export function updateItemQuery(txn: Sql, profileId: number, i: StudyItem) {
  return txn`UPDATE study_items SET status = ${i.status}, scheduled_date = ${i.scheduledDate}::date, topic_or_section = ${i.topicOrSection},
      notes = ${i.notes}, subject = ${i.subject}, category = ${i.category}, exam_id = ${i.examId}
    WHERE id = ${i.id} AND profile_id = ${profileId}
    RETURNING id, scheduled_date::text AS scheduled_date, subject, category, topic_or_section, status, exam_id, notes, est_minutes`
}

export const deleteItemQuery = (txn: Sql, profileId: number, id: number) =>
  txn`DELETE FROM study_items WHERE id = ${id} AND profile_id = ${profileId} RETURNING id`

/** [update exam, keep items' subject in step]. Missing fields keep their value. */
export function updateExamQueries(
  txn: Sql,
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

/** Unfinished items go with the exam; done items stay (history/streak) and are detached via ON DELETE SET NULL. */
export function deleteExamQueries(txn: Sql, profileId: number, id: number) {
  return [
    txn`DELETE FROM study_items WHERE exam_id = ${id} AND profile_id = ${profileId} AND status <> 'done' RETURNING id`,
    txn`DELETE FROM exams WHERE id = ${id} AND profile_id = ${profileId} RETURNING id`
  ]
}

/** [upsert overrides, park what can no longer happen on vacation days]. */
export function setDayQueries(txn: Sql, profileId: number, dates: IsoDate[], dayType: DayType | undefined, maxSlots: number | undefined) {
  const dayTypes = dates.map((d) => dayType ?? defaultDayType(d))
  const slots = maxSlots ?? DAILY_SLOT_CAP
  const updateDayType = dayType !== undefined
  const updateMaxSlots = maxSlots !== undefined
  return [
    txn`INSERT INTO calendar_days (profile_id, date, day_type, max_slots)
        SELECT ${profileId}::int, d, dt, ${slots}
        FROM unnest(${dates}::date[], ${dayTypes}::varchar[]) AS t(d, dt)
        ON CONFLICT (profile_id, date) DO UPDATE SET
          day_type = CASE WHEN ${updateDayType} THEN EXCLUDED.day_type ELSE calendar_days.day_type END,
          max_slots = CASE WHEN ${updateMaxSlots} THEN EXCLUDED.max_slots ELSE calendar_days.max_slots END
        RETURNING date::text AS date`,
    dayType === 'vacation'
      ? txn`UPDATE study_items SET status = 'spillover'
            WHERE profile_id = ${profileId} AND scheduled_date = ANY(${dates}::date[]) AND status = 'pending' AND category IN ('homework', 'next_day_prep')
            RETURNING id`
      : txn`SELECT id FROM study_items WHERE false`
  ]
}

/** [profile list (when given), exams, items]; case-insensitive match on `from`. */
export function renameSubjectQueries(txn: Sql, profileId: number, from: string, to: string, subjects?: string[]) {
  return [
    subjects
      ? txn`UPDATE student_profile SET subjects = ${subjects}::text[] WHERE id = ${profileId} RETURNING subjects`
      : txn`SELECT 1 WHERE false`,
    txn`UPDATE exams SET subject = ${to} WHERE profile_id = ${profileId} AND lower(subject) = lower(${from}) RETURNING id`,
    txn`UPDATE study_items SET subject = ${to} WHERE profile_id = ${profileId} AND lower(subject) = lower(${from}) RETURNING id`
  ]
}

/** Every query needed for one planned change, in order. */
export function queriesForStep(txn: Sql, profileId: number, step: ChangeStep) {
  switch (step.kind) {
    case 'insert_item':
      return [insertItemQuery(txn, profileId, step.item)]
    case 'update_item':
      return [updateItemQuery(txn, profileId, step.item)]
    case 'delete_item':
      return [deleteItemQuery(txn, profileId, step.id)]
    case 'update_exam':
      return updateExamQueries(txn, profileId, step.exam.id, {
        title: step.exam.title,
        subject: step.exam.subject,
        examDate: step.exam.examDate,
        color: step.exam.color
      })
    case 'delete_exam':
      return deleteExamQueries(txn, profileId, step.id)
    case 'set_day':
      return setDayQueries(txn, profileId, step.dates, step.dayType, step.maxSlots)
    case 'rename_subject':
      return renameSubjectQueries(txn, profileId, step.from, step.to, step.subjects)
  }
}
