import { beforeEach, describe, expect, it } from 'vitest'
import { executeTool } from '../../../server/agent/tools'
import { pageOf } from '../../../shared/utils/open-target'
import { exam, item, resetIds, snap, TODAY } from '../helpers'

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Biology'], notes: '' }
const snapshot = () =>
  snap({
    exams: [exam({ id: 3, subject: 'Biology', examDate: '2026-12-21' })],
    items: [item({ id: 7, subject: 'Biology', kind: 'exam_prep', examId: 3, scheduledDate: '2026-12-16' })]
  })
const show = (args: Record<string, unknown>) => executeTool('show_screen', args, { snapshot: snapshot(), profile })

beforeEach(() => resetIds())

describe('show_screen', () => {
  it.each([
    [{ open: 'day', date: '2026-12-18' }, { open: 'day', date: '2026-12-18' }, '/'],
    [{ open: 'calendar' }, { open: 'calendar', date: TODAY, view: 'month' }, '/calendar'],
    [{ open: 'calendar', date: '2027-01-12', view: 'week' }, { open: 'calendar', date: '2027-01-12', view: 'week' }, '/calendar'],
    [{ open: 'exam', exam_id: 3 }, { open: 'exam', examId: 3 }, '/exams'],
    [{ open: 'exam' }, { open: 'exam' }, '/exams'],
    [{ open: 'notes', subject: 'biology' }, { open: 'notes', subject: 'Biology' }, '/notes'],
    [{ open: 'profile' }, { open: 'profile' }, '/profile'],
    [{ open: 'add_task' }, { open: 'add_task' }, '/'],
    [{ open: 'add_exam' }, { open: 'add_exam' }, '/exams'],
    [{ open: 'task', task_id: 7 }, { open: 'task', taskId: 7 }, null]
  ])('opens %o', (args, target, page) => {
    const r = show(args)
    expect(r.ok).toBe(true)
    expect(r.screen).toEqual(target)
    expect(pageOf(r.screen!)).toBe(page)
  })

  it.each([[{ open: 'day' }], [{ open: 'exam', exam_id: 99 }], [{ open: 'task' }], [{ open: 'task', task_id: 99 }], [{ open: 'topic', topic_id: 99 }], [{ open: 'notes', subject: 'Latin' }]])(
    'fails on %o, so Levi does not say it is showing',
    (args) => {
      const r = show(args)
      expect(r.ok).toBe(false)
      expect(r.screen).toBeUndefined()
    }
  )
})
