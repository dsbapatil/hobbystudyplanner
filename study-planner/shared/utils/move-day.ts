import type { IsoDate, ScheduleSnapshot, StudyItem } from '../types/planner'
import { addDays } from './dates'
import { checkPlacement, deadlineFor, homeworkWindow, isRestDay, SEARCH_HORIZON_DAYS } from './rules'

// Which days a student may move a task to by hand. The server checks the same hard rules again.

/** The first day after `date` that is not a rest day. */
export function nextStudyDay(date: IsoDate, snapshot: ScheduleSnapshot): IsoDate {
  let d = addDays(date, 1)
  for (let i = 0; i < SEARCH_HORIZON_DAYS; i++, d = addDays(d, 1)) {
    if (!isRestDay(d, snapshot.overrides)) return d
  }
  return addDays(date, 1)
}

export function canMoveTo(item: StudyItem, date: IsoDate, snapshot: ScheduleSnapshot): boolean {
  return checkPlacement(
    { kind: item.kind, examId: item.examId, itemId: item.id, language: item.language, subject: item.subject, minutes: item.estMinutes },
    date,
    snapshot
  ).ok
}

/** First and last day (null = no end) a task can be on, or null when it has no other day to go to. */
export function moveWindow(item: StudyItem, snapshot: ScheduleSnapshot): { min: IsoDate; max: IsoDate | null } | null {
  if (item.kind === 'revision') return null
  const max = deadlineFor({ kind: item.kind, examId: item.examId, itemId: item.id, language: item.language, subject: item.subject }, snapshot)
  const from = item.kind === 'homework' ? homeworkWindow(item.scheduledDate, snapshot.overrides).from : snapshot.today
  const min = from > snapshot.today ? from : snapshot.today
  if (max && (max < min || (max === min && item.scheduledDate === min))) return null
  return { min, max }
}

/**
 * "I didn't finish everything": today's open homework and exam prep that may go to the next study day. Homework mostly
 * moves only into a weekend; the rest (`homeworkStays`) the student ticks off or removes. Vocab has its own practice daily.
 */
export function unfinishedToday(snapshot: ScheduleSnapshot): { date: IsoDate; move: StudyItem[]; homeworkStays: number } {
  const date = nextStudyDay(snapshot.today, snapshot)
  const open = snapshot.items.filter((i) => i.scheduledDate === snapshot.today && i.status === 'pending')
  const move = open.filter((i) => (i.kind === 'homework' || i.kind === 'exam_prep') && canMoveTo(i, date, snapshot))
  return { date, move, homeworkStays: open.filter((i) => i.kind === 'homework' && !move.includes(i)).length }
}
