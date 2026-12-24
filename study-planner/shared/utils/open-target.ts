import type { IsoDate } from '../types/planner'

/** An existing place in the app that Levi can open for the student (tool `show_screen`). Ids and dates only. */
export type OpenTarget =
  /** Home, on that day's list. */
  | { open: 'day'; date: IsoDate }
  /** Calendar page, on the week or month that holds the date. */
  | { open: 'calendar'; date: IsoDate; view: 'week' | 'month' }
  /** Exams page; without an id, on the next exam. */
  | { open: 'exam'; examId?: number }
  /** Notes page, on that subject's book. */
  | { open: 'notes'; subject: string }
  /** The notebook pop-up on that task or topic, over whatever page is open. */
  | { open: 'task'; taskId: number }
  | { open: 'topic'; topicId: number }
  /** Settings (the profile page). */
  | { open: 'profile' }
  /** The empty form to add a task (Home) or an exam (Exams). */
  | { open: 'add_task' }
  | { open: 'add_exam' }

/** The page a target lives on; null for the notebook, which opens over any page. */
export function pageOf(target: OpenTarget): '/' | '/calendar' | '/exams' | '/notes' | '/profile' | null {
  switch (target.open) {
    case 'day':
    case 'add_task': return '/'
    case 'calendar': return '/calendar'
    case 'exam':
    case 'add_exam': return '/exams'
    case 'notes': return '/notes'
    case 'profile': return '/profile'
    default: return null
  }
}
