import type { IsoDate, ScheduleSnapshot, SyllabusDraft } from '../types/planner'
import { listFreeDays } from './slots'

// Exam plan distribution (design-review C10): topics come from the student or the agent,
// dates are always assigned here so they respect the cap, day types and the exam deadline.

const DRAFT_EXAM_ID = -1

/** Turns free text ("one topic per line" or comma separated) into clean topic names. */
export function splitTopicsText(text: string): string[] {
  return text
    .split(/\r?\n|;/)
    .flatMap((line) => (line.includes(',') && !/\d,\d/.test(line) ? line.split(',') : [line]))
    .map((t) => t.replace(/^\s*(?:[-*•]\s*|\d+[.)]\s+)/, '').trim())
    .filter((t) => t.length > 0)
}

/**
 * Spreads topics evenly over the free days before the exam: first one topic per day
 * (evenly spaced), then a second pass on the same days if there are more topics than days.
 * Topics that do not fit get scheduledDate = null.
 */
export function distributeTopics(
  topics: string[],
  exam: { subject: string; title: string; examDate: IsoDate },
  snapshot: ScheduleSnapshot
): SyllabusDraft {
  // Treat the not-yet-saved exam as a real one so the normal placement rules apply.
  const draftSnapshot: ScheduleSnapshot = {
    ...snapshot,
    exams: [...snapshot.exams, { id: DRAFT_EXAM_ID, subject: exam.subject, title: exam.title, examDate: exam.examDate, color: '' }]
  }
  const freeDays = listFreeDays({ category: 'exam_prep', examId: DRAFT_EXAM_ID }, draftSnapshot)
  const remaining = new Map(freeDays.map((d) => [d.date, d.free]))
  const assigned: Array<IsoDate | null> = new Array(topics.length).fill(null)

  let next = 0
  while (next < topics.length) {
    const open = freeDays.map((d) => d.date).filter((d) => (remaining.get(d) ?? 0) > 0)
    if (open.length === 0) break
    const take = Math.min(open.length, topics.length - next)
    for (let k = 0; k < take; k++) {
      // Evenly spaced picks across the open days, keeping topic order chronological.
      const date = open[Math.floor((k * open.length) / take)]!
      assigned[next++] = date
      remaining.set(date, remaining.get(date)! - 1)
    }
  }

  const items = topics.map((topicOrSection, i) => ({ topicOrSection, scheduledDate: assigned[i] ?? null }))
  // Keep the plan in date order (later passes add to earlier days).
  items.sort((a, b) => (a.scheduledDate ?? '9999').localeCompare(b.scheduledDate ?? '9999'))
  return { subject: exam.subject, title: exam.title, examDate: exam.examDate, items }
}
