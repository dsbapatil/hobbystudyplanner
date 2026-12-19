import type { HomeEvent, HomeState, IsoDate, ScheduleSnapshot, StudyItem, UiText } from '../types/planner'
import { effectiveDayType, examById, isDayComplete, isRestDay } from './rules'
import { reshuffleTargets } from './reshuffle'
import { computeStreak } from './streak'

// The rule side of the home screen (05-layouts.md section 4): one pure function turns an event into the next
// state. The `default` layout itself (checklist + calendar) is drawn by SurfaceRenderer; this only decides the
// focus date, the banner and the assistant prompt. Same inputs always give the same output.

export function initialHome(today: IsoDate): HomeState {
  return { focusDate: today, banner: null, assistantPrompt: null }
}

/** Display-only filter used by DayChecklist when a Screen gives it a subject or an exam. */
export function filterItemsByScope(items: StudyItem[], scope: { subject?: string; examId?: number }): StudyItem[] {
  if (scope.examId != null) return items.filter((i) => i.examId === scope.examId)
  const subject = scope.subject?.trim().toLowerCase()
  return subject ? items.filter((i) => i.subject.trim().toLowerCase() === subject) : items
}

function overdueBanner(snapshot: ScheduleSnapshot, count: number): UiText {
  const nextExam = snapshot.exams.filter((e) => e.examDate > snapshot.today).sort((a, b) => a.examDate.localeCompare(b.examDate))[0]
  if (!nextExam) return { key: 'banner.behind', params: { count } }
  // Mention the next exam to show why catching up matters. Dates stay ISO; the UI formats them.
  return { key: 'banner.behindExam', params: { count, examSubject: nextExam.subject, examDate: nextExam.examDate } }
}

/** Exam prep that needs a new day: overdue, on/after its exam, or left without a day while its exam is still to come. The "catch up" button works on these. */
export function overdueExamPrep(snapshot: ScheduleSnapshot): StudyItem[] {
  const noDay = snapshot.items.filter((i) => {
    const exam = i.kind === 'exam_prep' && i.status === 'spillover' ? examById(i.examId, snapshot.exams) : undefined
    return !!exam && exam.examDate > snapshot.today
  })
  return [...reshuffleTargets(snapshot).filter((i) => examById(i.examId, snapshot.exams)), ...noDay]
}

/** The calm default for a date: overdue work first, then rest day, day complete, vacation, or nothing to say. */
function rules(snapshot: ScheduleSnapshot, focusDate: IsoDate, banner?: UiText): HomeState {
  const overdue = overdueExamPrep(snapshot)
  if (overdue.length > 0) return { focusDate, banner: overdueBanner(snapshot, overdue.length), assistantPrompt: { key: 'assistant.pickPlan' } }
  if (isRestDay(focusDate, snapshot.overrides)) return { focusDate, banner: banner ?? { key: 'banner.restDay' }, assistantPrompt: null }
  if (focusDate === snapshot.today && isDayComplete(focusDate, snapshot.items)) {
    const streak = computeStreak(snapshot.items, snapshot.today, snapshot.overrides)
    return { focusDate, banner: banner ?? { key: 'banner.dayComplete', params: { streak } }, assistantPrompt: { key: 'assistant.dayComplete' } }
  }
  if (effectiveDayType(focusDate, snapshot.overrides) === 'vacation') return { focusDate, banner: banner ?? { key: 'banner.vacationMode' }, assistantPrompt: null }
  return { focusDate, banner: banner ?? null, assistantPrompt: null }
}

export function resolveHome(event: HomeEvent, current: HomeState, snapshot: ScheduleSnapshot): HomeState {
  switch (event.type) {
    case 'opened':
      return rules(snapshot, snapshot.today)
    case 'task_changed':
    case 'day_completed':
    case 'reset':
      return rules(snapshot, current.focusDate)
    case 'progress_made':
      return { ...current, banner: { key: 'banner.madeProgress' } }
    case 'plan_saved':
      return rules(snapshot, current.focusDate, { key: event.what === 'exam' ? 'banner.examSaved' : 'banner.planUpdated' })
    case 'date_selected':
    case 'day_type_changed':
      return rules(snapshot, event.date)
    case 'day_session_changed':
      return rules(snapshot, event.date, { key: event.session === 'normal' ? 'banner.normalDay' : 'banner.extendedDay' })
    case 'agent_reply': {
      const next = event.focusDate && event.focusDate !== current.focusDate ? rules(snapshot, event.focusDate) : current
      return { ...next, assistantPrompt: { text: event.replyText } }
    }
  }
}
