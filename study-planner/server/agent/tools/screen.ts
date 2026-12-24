import { z } from 'zod'
import { notePreviewText } from '../../../shared/utils/notes'
import type { OpenTarget } from '../../../shared/utils/open-target'
import { isStudyTopic } from '../../../shared/utils/workload'
import type { ToolContext } from '../types'
import { defineTool, fail, isoDateArg } from './define'

const schema = z.object({
  open: z.enum(['day', 'calendar', 'exam', 'notes', 'task', 'topic', 'profile', 'add_task', 'add_exam']),
  date: isoDateArg.optional().describe('day: required. calendar: any day in the week or month to show (default today).'),
  view: z.enum(['week', 'month']).optional().describe('calendar only, default month'),
  exam_id: z.number().int().optional().describe('exam: which exam; leave out for the next one'),
  task_id: z.number().int().optional().describe('task: required'),
  topic_id: z.number().int().optional().describe('topic: required'),
  subject: z.string().trim().max(64).optional().describe('notes: required')
})

function targetOf(a: z.infer<typeof schema>, { snapshot }: ToolContext): OpenTarget | string {
  switch (a.open) {
    case 'day':
      return a.date ? { open: 'day', date: a.date } : 'day needs a date.'
    case 'calendar':
      return { open: 'calendar', date: a.date ?? snapshot.today, view: a.view ?? 'month' }
    case 'exam':
      if (a.exam_id == null) return snapshot.exams.some((e) => e.examDate >= snapshot.today) ? { open: 'exam' } : 'There is no upcoming exam to show.'
      return snapshot.exams.some((e) => e.id === a.exam_id) ? { open: 'exam', examId: a.exam_id } : `Unknown exam_id ${a.exam_id}.`
    case 'task':
      return snapshot.items.some((i) => i.id === a.task_id) ? { open: 'task', taskId: a.task_id! } : `Unknown or missing task_id ${a.task_id ?? ''}.`
    case 'topic':
      return (snapshot.topics ?? []).some((t) => t.id === a.topic_id) ? { open: 'topic', topicId: a.topic_id! } : `Unknown or missing topic_id ${a.topic_id ?? ''}.`
    case 'profile':
    case 'add_task':
    case 'add_exam':
      return { open: a.open }
    case 'notes': {
      // The same subjects as the Notes page: the ones with study topics or with a note.
      const names = [
        ...snapshot.items.filter(isStudyTopic).map((i) => i.subject),
        ...(snapshot.topics ?? []).filter((t) => notePreviewText(t.studyNote)).map((t) => t.subject)
      ]
      const subject = names.find((n) => n.toLowerCase() === a.subject?.toLowerCase())
      return subject ? { open: 'notes', subject } : `No notes for "${a.subject ?? ''}". Subjects with notes: ${[...new Set(names)].join(', ') || 'none'}.`
    }
  }
}

export const showScreen = defineTool({
  name: 'show_screen',
  kind: 'read',
  description:
    'Open a place in the app for the student, right after your reply. open: "day" = one day\'s task list; "calendar" = the calendar on a week or month; "exam" = an exam with its topics and progress; "notes" = a subject\'s notebook; "task" / "topic" = the notebook on that one task or topic with its note; "profile" = the settings (subjects, PIN, language, what you remember); "add_task" / "add_exam" = the empty form, when they want to fill it in themselves. Once per answer, the last call counts.',
  schema,
  run: (args, ctx) => {
    const target = targetOf(args, ctx)
    if (typeof target === 'string') return fail('bad_screen', target)
    return { result: { ok: true, opens_after_reply: target }, screen: target }
  }
})
