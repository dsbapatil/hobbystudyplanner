import type { ScheduleSnapshot, StudentProfile } from '../../shared/types/planner'
import { addDays, daysBetween, weekday } from '../../shared/utils/dates'
import { dayInfo, isOverdue, overdueItems } from '../../shared/utils/rules'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const SUMMARY_DAYS = 14

export function profileText(profile: StudentProfile): string {
  const lang = profile.locale === 'nl' ? 'Dutch (nl)' : 'English (en)'
  return [
    '## Student profile',
    `Name: ${profile.name || '(unknown)'}`,
    `School year: ${profile.schoolYear || '(unknown)'}`,
    `Subjects: ${profile.subjects.length ? profile.subjects.join(', ') : '(none listed)'}`,
    `Notes from the student: ${profile.notes.trim() || '(none)'}`,
    `Reply language: ${lang}. Write replyText in this language.`
  ].join('\n')
}

export function scheduleSummaryText(snapshot: ScheduleSnapshot): string {
  const { today } = snapshot
  const lines: string[] = [`## Schedule summary`, `Today: ${today} (${WEEKDAYS[weekday(today)]})`, '', `Next ${SUMMARY_DAYS} days (date, weekday, day type, load used/max):`]

  for (let i = 0; i < SUMMARY_DAYS; i++) {
    const d = addDays(today, i)
    const info = dayInfo(d, snapshot)
    lines.push(`- ${d} ${WEEKDAYS[weekday(d)]} ${info.dayType} ${info.used}/${info.maxSlots}${info.free === 0 ? ' FULL' : ''}`)
  }

  lines.push('', 'Upcoming exams:')
  const exams = snapshot.exams.filter((e) => e.examDate >= today).sort((a, b) => a.examDate.localeCompare(b.examDate))
  if (exams.length === 0) lines.push('- none')
  for (const e of exams) {
    const prep = snapshot.items.filter((i) => i.examId === e.id && i.category === 'exam_prep')
    const done = prep.filter((i) => i.status === 'done').length
    const overdue = prep.filter((i) => isOverdue(i, today)).length
    lines.push(
      `- #${e.id} ${e.subject} "${e.title}" on ${e.examDate} (in ${daysBetween(today, e.examDate)} days): prep ${done}/${prep.length} done${overdue ? `, ${overdue} overdue` : ''}`
    )
  }

  const overdue = overdueItems(snapshot)
  const movable = overdue.filter((i) => i.category === 'exam_prep').length
  lines.push('', `Overdue items: ${overdue.length} (${movable} exam_prep can be rescheduled; the rest is parked automatically)`)
  return lines.join('\n')
}

/** Per-request context appended to the static system prompt. */
export function buildContextText(snapshot: ScheduleSnapshot, profile: StudentProfile): string {
  return `# Context for this request\n${profileText(profile)}\n\n${scheduleSummaryText(snapshot)}`
}
