import type { Topic } from '#shared/types/planner'
import { mapTopic, useDb } from '../utils/db'
import type { ServiceResult } from './student'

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
