import type { IsoDate, StudyItem } from '#shared/types/planner'
import { resolveItemPatch, type ItemPatch } from '#shared/utils/changes'
import { isDayComplete } from '#shared/utils/rules'
import { loadSnapshot, mapItem, useDb } from '../utils/db'
import { syncTopicQueries, updateItemQuery } from '../utils/mutations'
import type { ServiceResult } from './student'

/** Granular task update (drag date, text edit, status, notes): hard rules only. */
export async function updateTask(
  profileId: number,
  today: IsoDate,
  taskId: number,
  patch: ItemPatch
): Promise<ServiceResult<{ item: StudyItem; dayCompleted: boolean }>> {
  const snapshot = await loadSnapshot(profileId, today)
  const existing = snapshot.items.find((i) => i.id === taskId)
  if (!existing) return { ok: false, error: 'not_found' }
  const resolved = resolveItemPatch(existing, patch, snapshot)
  if (!resolved.ok) return { ok: false, error: resolved.error }
  const [rows] = await useDb().transaction((txn) => [updateItemQuery(txn, profileId, resolved.next), ...syncTopicQueries(txn, profileId)])
  const row = rows?.[0]
  if (!row) return { ok: false, error: 'not_found' }
  const updated = mapItem(row)
  const items = snapshot.items.map((i) => (i.id === taskId ? updated : i))
  const dayCompleted = updated.status === 'done' && isDayComplete(updated.scheduledDate, items)
  return { ok: true, data: { item: updated, dayCompleted } }
}

/** Marks the given pending tasks as spillover (auto-park of overdue homework and vocab). */
export async function parkTasks(profileId: number, ids: number[]): Promise<void> {
  if (ids.length === 0) return
  await useDb()`UPDATE study_items SET status = 'spillover' WHERE profile_id = ${profileId} AND id = ANY(${ids}::int[]) AND status = 'pending'`
}
