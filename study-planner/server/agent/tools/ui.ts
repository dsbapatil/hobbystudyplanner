import { z } from 'zod'
import type { AgentUiAction } from '../../../shared/types/planner'
import { AGENT_SURFACE_MODES } from '../types'
import { defineTool, fail, isoDateArg, ok } from './define'

export const showWidget = defineTool({
  name: 'show_widget',
  kind: 'ui',
  description:
    'Show the right view or widget to the student: switch screens (calendar, exams progress, notes), focus a specific date on the calendar/checklist, open a specific task notebook by task_id, or open a planner mode (normal_day, behind_schedule, exam_planning). Proposals already switch the screen themselves; use this to show views, dates, or notes.',
  schema: z.object({
    mode: z.enum(AGENT_SURFACE_MODES).optional().describe('Planner mode on the calendar view: normal_day, behind_schedule, or exam_planning'),
    view: z.enum(['calendar', 'exams', 'notes']).optional().describe('Screen to show: calendar (today & schedule), exams (exam progress), or notes (notes library)'),
    focus_date: isoDateArg.optional().describe('Focus a specific date (YYYY-MM-DD) on the calendar and checklist'),
    subject: z.string().min(1).max(60).optional().describe('Optional subject filter when opening the notes view'),
    task_id: z.number().int().optional().describe('Open the notebook modal for a specific study item id')
  }),
  run: ({ mode, view, focus_date, subject, task_id }, { snapshot }) => {
    if (!mode && !view && !focus_date && task_id == null) {
      return fail('nothing_requested', 'Specify at least one of mode, view, focus_date, or task_id.')
    }

    const uiAction: AgentUiAction = {}
    if (view) uiAction.view = view
    if (focus_date) {
      uiAction.focusDate = focus_date
      if (!uiAction.view) uiAction.view = 'calendar'
    }
    if (subject && uiAction.view === 'notes') uiAction.subject = subject.trim()
    if (task_id != null) {
      const exists = snapshot.items.some((i) => i.id === task_id)
      if (!exists) return fail('unknown_item', `No study item with id ${task_id}.`)
      uiAction.openTaskId = task_id
    }
    if (mode === 'exam_planning') {
      uiAction.openExamWizard = true
      if (!uiAction.view) uiAction.view = 'calendar'
    } else if (mode && !uiAction.view) {
      uiAction.view = 'calendar'
    }

    return {
      ...ok({ requested: { mode, view: uiAction.view, focus_date, subject: uiAction.subject, task_id } }),
      ...(mode ? { widgetMode: mode } : {}),
      ...(Object.keys(uiAction).length > 0 ? { uiAction } : {})
    }
  }
})

