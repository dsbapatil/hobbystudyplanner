import { z } from 'zod'
import { addDays, dateRange, daysBetween } from '../../../shared/utils/dates'
import { dayInfo, examById, isCategoryAllowed, isOverdue, itemsOn, overdueItems, SEARCH_HORIZON_DAYS } from '../../../shared/utils/rules'
import type { StudyItem } from '../../../shared/types/planner'
import { defineTool, fail, isoDateArg, ok } from './define'

const MAX_RANGE_DAYS = 31
const DEFAULT_FREE_WINDOW_DAYS = 14

export const compactItem = (i: StudyItem) => ({
  id: i.id,
  date: i.scheduledDate,
  subject: i.subject,
  category: i.category,
  topic: i.topicOrSection,
  status: i.status,
  exam_id: i.examId
})

export const getSchedule = defineTool({
  name: 'get_schedule',
  kind: 'read',
  description:
    'Days between from and to (inclusive, max 31 days) with day type, load (used/max slots) and the items on each day.',
  schema: z.object({ from: isoDateArg.describe('First date, YYYY-MM-DD'), to: isoDateArg.describe('Last date, YYYY-MM-DD') }),
  run: ({ from, to }, { snapshot }) => {
    if (to < from) return fail('invalid_range', 'to must not be before from')
    if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) return fail('range_too_large', `Ask for at most ${MAX_RANGE_DAYS} days at a time`)
    const days = dateRange(from, to).map((date) => {
      const info = dayInfo(date, snapshot)
      return {
        date,
        type: info.dayType,
        load: `${info.used}/${info.maxSlots}`,
        free: info.free,
        items: itemsOn(date, snapshot.items).map(compactItem)
      }
    })
    return ok({ today: snapshot.today, days })
  }
})

export const getExams = defineTool({
  name: 'get_exams',
  kind: 'read',
  description: 'Upcoming exams (today or later) with preparation progress (done / total exam_prep items).',
  schema: z.object({}),
  run: (_args, { snapshot }) => {
    const exams = snapshot.exams
      .filter((e) => e.examDate >= snapshot.today)
      .sort((a, b) => a.examDate.localeCompare(b.examDate))
      .map((e) => {
        const prep = snapshot.items.filter((i) => i.examId === e.id && i.category === 'exam_prep')
        return {
          id: e.id,
          subject: e.subject,
          title: e.title,
          date: e.examDate,
          days_left: daysBetween(snapshot.today, e.examDate),
          prep: {
            total: prep.length,
            done: prep.filter((i) => i.status === 'done').length,
            pending: prep.filter((i) => i.status === 'pending').length,
            parked: prep.filter((i) => i.status === 'spillover').length,
            overdue: prep.filter((i) => isOverdue(i, snapshot.today)).length
          }
        }
      })
    return ok({ exams })
  }
})

export const getOverdue = defineTool({
  name: 'get_overdue',
  kind: 'read',
  description:
    'Pending items whose date has passed. Only exam_prep can be rescheduled; overdue homework and next_day_prep are parked automatically by the app.',
  schema: z.object({}),
  run: (_args, { snapshot }) => {
    const items = overdueItems(snapshot).map((i) => ({
      ...compactItem(i),
      reschedulable: i.category === 'exam_prep',
      exam_date: examById(i.examId, snapshot.exams)?.examDate ?? null
    }))
    return ok({ count: items.length, items })
  }
})

export const findFreeSlots = defineTool({
  name: 'find_free_slots',
  kind: 'read',
  description:
    'Days from today with at least one free slot, earliest first. before_date is exclusive (default: 14 days from today). Homework and next_day_prep fit on school days and weekends (not vacation days); exam_prep fits any day type.',
  schema: z.object({
    before_date: isoDateArg.optional().describe('Only days strictly before this date, YYYY-MM-DD'),
    count: z.number().int().min(1).max(14).describe('Maximum number of days to return (1-14)')
  }),
  run: ({ before_date, count }, { snapshot }) => {
    const requested = before_date ?? addDays(snapshot.today, DEFAULT_FREE_WINDOW_DAYS)
    const horizon = addDays(snapshot.today, SEARCH_HORIZON_DAYS)
    const end = requested < horizon ? requested : horizon
    const days = dateRange(snapshot.today, addDays(end, -1))
      .map((d) => dayInfo(d, snapshot))
      .filter((d) => d.free > 0)
      .slice(0, count)
      .map((d) => ({ date: d.date, type: d.dayType, free: d.free, max: d.maxSlots, homework_allowed: isCategoryAllowed('homework', d.dayType) }))
    return ok({ days })
  }
})
