import type { ItemMove, ScheduleSnapshot, StudyItem } from '../types/planner'
import { examById, overdueItems } from './rules'

/**
 * Overdue homework and vocab are parked automatically as spillover.
 * Returns the moves; the server applies them on app open.
 */
export function autoParkMoves(snapshot: ScheduleSnapshot): ItemMove[] {
  return overdueItems(snapshot)
    .filter((i) => i.kind === 'homework' || i.kind === 'vocab')
    .map((i) => ({ itemId: i.id, newStatus: 'spillover' as const }))
}

/** Exam prep is the only kind that gets reshuffled: overdue items, or items now on/after their exam date. */
export function reshuffleTargets(snapshot: ScheduleSnapshot): StudyItem[] {
  return snapshot.items.filter((i) => {
    if (i.kind !== 'exam_prep' || i.status !== 'pending') return false
    if (i.scheduledDate < snapshot.today) return true
    const exam = examById(i.examId, snapshot.exams)
    return !!exam && i.scheduledDate >= exam.examDate
  })
}
