import type { IsoDate, ScheduleSnapshot } from '../types/planner'
import { addDays, daysBetween } from './dates'
import { isOverdue } from './rules'
import { dayFreeSlots } from './workload'

export type ExamRisk = 'ok' | 'tight' | 'at_risk'

export interface ExamInsight {
  id: number
  subject: string
  title: string
  examDate: IsoDate
  daysLeft: number
  prepTotal: number
  prepDone: number
  /** Prep items not done yet (pending or parked). */
  prepRemaining: number
  overdue: number
  /** Free sessions (budget minus load, in ~40 min) on days from today up to the day before the exam. */
  freeSlotsBefore: number
  /** Slots this exam's own not-done prep already holds before the exam; room = free + these. */
  roomSlots: number
  risk: ExamRisk
  /** True when the exam has no prep items at all. */
  noPlan: boolean
}

/** Deterministic readiness per upcoming exam, nearest first. */
export function examInsights(snapshot: ScheduleSnapshot): ExamInsight[] {
  const { today } = snapshot
  const exams = snapshot.exams
    .filter((e) => e.examDate >= today)
    .sort((a, b) => a.examDate.localeCompare(b.examDate) || a.id - b.id)

  return exams.map((e) => {
    const prep = snapshot.items.filter((i) => i.examId === e.id && (i.kind === 'exam_prep' || i.kind === 'revision'))
    const notDone = prep.filter((i) => i.status !== 'done')
    const daysLeft = daysBetween(today, e.examDate)
    let free = 0
    for (let i = 0; i < daysLeft; i++) free += dayFreeSlots(addDays(today, i), snapshot)
    const roomSlots = free + notDone.filter((i) => i.status === 'pending' && i.scheduledDate >= today && i.scheduledDate < e.examDate).length
    const overdue = prep.filter((i) => isOverdue(i, today)).length
    const remaining = notDone.length
    const noPlan = prep.length === 0
    let risk: ExamRisk = 'ok'
    if (remaining > roomSlots) risk = 'at_risk'
    else if (remaining > roomSlots * 0.7 || (overdue > 0 && daysLeft <= 7)) risk = 'tight'
    return {
      id: e.id, subject: e.subject, title: e.title, examDate: e.examDate, daysLeft,
      prepTotal: prep.length, prepDone: prep.length - remaining, prepRemaining: remaining,
      overdue, freeSlotsBefore: free, roomSlots, risk, noPlan
    }
  })
}
