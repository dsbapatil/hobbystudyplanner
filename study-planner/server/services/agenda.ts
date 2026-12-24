import type { IsoDate, StudyItem, TaskKind } from '#shared/types/planner'
import { planChange, resolveItemPatch, type ItemPatch } from '#shared/utils/changes'
import { addDays, dateRange, daysBetween } from '#shared/utils/dates'
import { dayInfo, isDayComplete, itemsOn } from '#shared/utils/rules'
import { dayBudgetMinutes, dayLoadMinutes, revisionDates } from '#shared/utils/workload'
import { loadSnapshot, mapItem, useDb } from '../utils/db'
import { deleteItemQuery, detachRevisionsQuery, queriesForStep, syncTopicQueries, updateItemQuery } from '../utils/mutations'
import { saveDirect } from './direct'
import type { ServiceResult } from './student'

const MAX_AGENDA_RANGE_DAYS = 62

export interface NewTaskInput {
  date: IsoDate
  subject: string
  kind: TaskKind
  language?: string | null
  topicOrSection: string
  examId?: number | null
  description?: string
  notes?: string
}

/** Reads agenda days (type, session, capacity, load, tasks) and exams for [from..to] (02-services.md §4). */
export async function getAgenda(
  profileId: number,
  today: IsoDate,
  from?: IsoDate,
  to?: IsoDate
): Promise<ServiceResult<{ today: IsoDate; from: IsoDate; to: IsoDate; days: unknown[]; exams: unknown[] }>> {
  const start = from ?? today
  const end = to ?? addDays(start, 6)
  if (end < start) return { ok: false, error: 'invalid_range' }
  if (daysBetween(start, end) + 1 > MAX_AGENDA_RANGE_DAYS) return { ok: false, error: 'range_too_large' }
  const snapshot = await loadSnapshot(profileId, today)
  const revisions = revisionDates(snapshot)
  const days = dateRange(start, end).map((date) => {
    const info = dayInfo(date, snapshot)
    return {
      date,
      dayType: info.dayType,
      session: info.session,
      remark: info.remark,
      capacityMinutes: dayBudgetMinutes(date, snapshot),
      loadMinutes: dayLoadMinutes(date, snapshot),
      isRevisionDay: revisions.has(date),
      tasks: itemsOn(date, snapshot.items)
    }
  })
  return { ok: true, data: { today, from: start, to: end, days, exams: snapshot.exams } }
}

/** Granular task creation: checks hard rules only (02-services.md §3-4). */
export async function addTask(
  profileId: number,
  today: IsoDate,
  input: NewTaskInput
): Promise<ServiceResult<{ task: StudyItem }>> {
  const snapshot = await loadSnapshot(profileId, today)
  const planned = planChange(
    {
      op: 'add_item',
      summary: input.topicOrSection,
      item: {
        date: input.date,
        subject: input.subject,
        kind: input.kind,
        ...(input.language ? { language: input.language } : {}),
        topicOrSection: input.topicOrSection,
        examId: input.examId ?? null,
        ...(input.description ? { description: input.description } : {}),
        ...(input.notes ? { notes: input.notes } : {})
      }
    },
    snapshot,
    { checkRules: false }
  )
  if (!planned.ok) return { ok: false, error: planned.error }
  const step = planned.step
  if (step.kind !== 'insert_item') return { ok: false, error: 'validation' }
  const [rows] = await useDb().transaction((txn) => [...queriesForStep(txn, profileId, step), ...syncTopicQueries(txn, profileId)])
  const row = rows?.[0]
  if (!row) return { ok: false, error: 'server_error' }
  return { ok: true, data: { task: mapItem(row) } }
}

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
  const [, rows] = await useDb().transaction((txn) => [
    detachRevisionsQuery(txn, profileId),
    updateItemQuery(txn, profileId, resolved.next),
    ...syncTopicQueries(txn, profileId)
  ])
  const row = rows?.[0]
  if (!row) return { ok: false, error: 'not_found' }
  const updated = mapItem(row)
  const items = snapshot.items.map((i) => (i.id === taskId ? updated : i))
  const dayCompleted = updated.status === 'done' && isDayComplete(updated.scheduledDate, items)
  return { ok: true, data: { item: updated, dayCompleted } }
}

/** Adds several tasks: all of them or none. */
export const addTasks = (profileId: number, today: IsoDate, tasks: NewTaskInput[]) =>
  saveDirect(profileId, today, tasks.map((t) => ({ op: 'add_item', item: { ...t, language: t.language ?? undefined, examId: t.examId ?? null } })))

/** Moves several tasks to one day: all of them or none. */
export const moveTasks = (profileId: number, today: IsoDate, ids: number[], date: IsoDate) =>
  saveDirect(profileId, today, ids.map((itemId) => ({ op: 'update_item', itemId, patch: { scheduledDate: date, status: 'pending' } })))

/** Granular task deletion (02-services.md §4). */
export async function removeTask(profileId: number, taskId: number): Promise<ServiceResult<{ deletedId: number }>> {
  const [rows] = await useDb().transaction((txn) => [deleteItemQuery(txn, profileId, taskId)])
  if (!rows?.length) return { ok: false, error: 'not_found' }
  return { ok: true, data: { deletedId: taskId } }
}

/** Marks the given pending tasks as spillover (auto-park of overdue homework and vocab). */
export async function parkTasks(profileId: number, ids: number[]): Promise<void> {
  if (ids.length === 0) return
  await useDb()`UPDATE study_items SET status = 'spillover' WHERE profile_id = ${profileId} AND id = ANY(${ids}::int[]) AND status = 'pending'`
}
