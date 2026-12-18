import type { IsoDate, Topic } from '#shared/types/planner'
import { summarizeChange } from '#shared/utils/change-summary'
import type { ProposeParams, ProposeResult } from '#shared/utils/engine'
import { loadProfile, loadSnapshot, mapTopic, useDb } from '../utils/db'
import { proposeAgenda } from './engine'
import type { ServiceResult } from './student'

/** Lists all topics for the student, optionally filtered by subject. */
export async function listTopics(profileId: number, subject?: string): Promise<ServiceResult<Topic[]>> {
  const clean = subject?.trim()
  const rows = clean
    ? await useDb()`SELECT id, subject, name, study_note FROM topics WHERE profile_id = ${profileId} AND lower(subject) = lower(${clean}) ORDER BY name`
    : await useDb()`SELECT id, subject, name, study_note FROM topics WHERE profile_id = ${profileId} ORDER BY subject, name`
  return { ok: true, data: rows.map(mapTopic) }
}

/** Adds a topic. One that already exists is returned as it is, so its note is never lost. */
export async function addTopic(profileId: number, input: { subject: string; name: string }): Promise<ServiceResult<Topic>> {
  const sql = useDb()
  await sql`INSERT INTO topics (profile_id, subject, name) VALUES (${profileId}, ${input.subject}, ${input.name}) ON CONFLICT DO NOTHING`
  const rows = await sql`SELECT id, subject, name, study_note FROM topics
    WHERE profile_id = ${profileId} AND lower(subject) = lower(${input.subject}) AND lower(name) = lower(${input.name})`
  return rows[0] ? { ok: true, data: mapTopic(rows[0]) } : { ok: false, error: 'server_error' }
}

/** Rename a topic (updating linked tasks) and/or update its lasting study_note. */
export async function updateTopic(
  profileId: number,
  topicId: number,
  patch: { name?: string; studyNote?: string }
): Promise<ServiceResult<Topic>> {
  const nextName = patch.name?.trim()
  if (patch.name !== undefined && !nextName) return { ok: false, error: 'validation' }
  if (nextName === undefined && patch.studyNote === undefined) return { ok: false, error: 'nothing_to_update' }

  const sql = useDb()
  if (nextName !== undefined) {
    const conflict = await sql`
      SELECT o.id FROM topics t
      JOIN topics o ON o.profile_id = t.profile_id AND o.id <> t.id
        AND lower(o.subject) = lower(t.subject) AND lower(o.name) = lower(${nextName})
      WHERE t.id = ${topicId} AND t.profile_id = ${profileId}
      LIMIT 1`
    if (conflict.length > 0) return { ok: false, error: 'duplicate_topic' }
  }

  const [updatedRows] = await sql.transaction((txn) => [
    txn`UPDATE topics
        SET name = COALESCE(${nextName ?? null}, name),
            study_note = COALESCE(${patch.studyNote ?? null}, study_note)
        WHERE id = ${topicId} AND profile_id = ${profileId}
        RETURNING id, subject, name, study_note`,
    nextName !== undefined
      ? txn`UPDATE study_items SET topic_or_section = ${nextName} WHERE topic_id = ${topicId} AND profile_id = ${profileId}`
      : txn`SELECT 1 WHERE false`
  ])
  if (!updatedRows?.[0]) return { ok: false, error: 'not_found' }
  return { ok: true, data: mapTopic(updatedRows[0]) }
}

/** Deletes a topic and cascade-deletes its tasks (02-services.md section 9). */
export async function deleteTopic(profileId: number, topicId: number): Promise<ServiceResult<{ deleted: true }>> {
  const [, deletedTopic] = await useDb().transaction((txn) => [
    txn`DELETE FROM study_items WHERE topic_id = ${topicId} AND profile_id = ${profileId}`,
    txn`DELETE FROM topics WHERE id = ${topicId} AND profile_id = ${profileId} RETURNING id`
  ])
  if (!deletedTopic?.length) return { ok: false, error: 'not_found' }
  return { ok: true, data: { deleted: true } }
}

/**
 * Adds, renames, removes, or reorders an exam's unfinished topics and re-plans through the engine.
 * Returns a proposal with options (and fingerprint) for the caller to apply via EngineService.scheduleAgenda.
 */
export async function setExamTopics(
  profileId: number,
  today: IsoDate,
  examId: number,
  topics: string[],
  params: ProposeParams = {}
): Promise<ServiceResult<ProposeResult & { fingerprint: string }>> {
  const [snapshot, profile] = await Promise.all([loadSnapshot(profileId, today), loadProfile(profileId)])
  if (!snapshot.exams.some((e) => e.id === examId)) return { ok: false, error: 'not_found' }
  const summary = summarizeChange({ op: 'set_exam_scope', examId, topics }, snapshot, profile?.locale ?? 'en')
  return proposeAgenda(profileId, today, [{ op: 'set_exam_scope', summary, examId, topics }], params)
}
