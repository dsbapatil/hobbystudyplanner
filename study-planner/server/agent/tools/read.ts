import { z } from 'zod'
import { addDays, dateRange, daysBetween } from '../../../shared/utils/dates'
import { countsTowardCap, dayInfo, examById, isCategoryAllowed, isDayComplete, isOverdue, isRequired, itemsOn, overdueItems, SEARCH_HORIZON_DAYS } from '../../../shared/utils/rules'
import { DEFAULT_ITEM_MINUTES, dayBudgetMinutes, dayLoadMinutes, revisionDates } from '../../../shared/utils/workload'
import { computeStreak } from '../../../shared/utils/streak'
import type { StudyItem } from '../../../shared/types/planner'
import { defineTool, fail, isoDateArg, ok } from './define'

const MAX_RANGE_DAYS = 31
const DEFAULT_FREE_WINDOW_DAYS = 14
const MAX_SCOPE_ITEMS = 40
const NOTES_PREVIEW_CHARS = 160
const MAX_NOTES_RETURNED = 1200

const notesPreview = (notes: string): string => {
  const clean = (notes ?? '').trim().replace(/\s+/g, ' ')
  if (!clean) return ''
  return clean.length > NOTES_PREVIEW_CHARS ? `${clean.slice(0, NOTES_PREVIEW_CHARS - 1)}…` : clean
}

export const compactItem = (i: StudyItem) => ({
  id: i.id,
  date: i.scheduledDate,
  subject: i.subject,
  category: i.category,
  topic: i.topicOrSection,
  status: i.status,
  exam_id: i.examId,
  est_minutes: i.estMinutes ?? DEFAULT_ITEM_MINUTES,
  ...(i.notes.trim() ? { notes: i.notes.trim().slice(0, 300) } : {})
})

export const getSchedule = defineTool({
  name: 'get_schedule',
  kind: 'read',
  description:
    'Days between from and to (inclusive, max 31 days) with day type, loadMinutes (pending work) vs budgetMinutes (the day\'s soft study budget; 0 = rest day), whether it is a revision_day, and the items on each day (with id, est_minutes, notes, exam_id). Look at this before adding or moving anything onto a date.',
  schema: z.object({ from: isoDateArg.describe('First date, YYYY-MM-DD'), to: isoDateArg.describe('Last date, YYYY-MM-DD') }),
  run: ({ from, to }, { snapshot }) => {
    if (to < from) return fail('invalid_range', 'to must not be before from')
    if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) return fail('range_too_large', `Ask for at most ${MAX_RANGE_DAYS} days at a time`)
    const revisions = revisionDates(snapshot)
    const days = dateRange(from, to).map((date) => {
      const info = dayInfo(date, snapshot)
      return {
        date,
        type: info.dayType,
        loadMinutes: dayLoadMinutes(date, snapshot),
        budgetMinutes: dayBudgetMinutes(date, snapshot),
        revision_day: revisions.has(date),
        items: itemsOn(date, snapshot.items).map(compactItem)
      }
    })
    return ok({ today: snapshot.today, days })
  }
})

export const getExams = defineTool({
  name: 'get_exams',
  kind: 'read',
  description: 'Upcoming exams (today or later) with ids, preparation progress (done / total exam_prep items) and the exam scope: the list of its study items with ids.',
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
          },
          // The exam's scope: its study items (ids can be used with propose_changes).
          items: prep.slice(0, MAX_SCOPE_ITEMS).map((i) => ({ id: i.id, date: i.scheduledDate, topic: i.topicOrSection, status: i.status })),
          ...(prep.length > MAX_SCOPE_ITEMS ? { items_truncated: true } : {})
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
    'Lighter days from today (under their minute budget, not rest days, not revision days), earliest first, with loadMinutes, budgetMinutes and roomMinutes. before_date is exclusive (default: 14 days from today). Homework and next_day_prep fit on school days and weekends (not vacation days); exam_prep fits any day type. There is no hard limit per day: a heavier day is allowed but should be avoided.',
  schema: z.object({
    before_date: isoDateArg.optional().describe('Only days strictly before this date, YYYY-MM-DD'),
    count: z.number().int().min(1).max(14).describe('Maximum number of days to return (1-14)')
  }),
  run: ({ before_date, count }, { snapshot }) => {
    const requested = before_date ?? addDays(snapshot.today, DEFAULT_FREE_WINDOW_DAYS)
    const horizon = addDays(snapshot.today, SEARCH_HORIZON_DAYS)
    const end = requested < horizon ? requested : horizon
    const revisions = revisionDates(snapshot)
    const days = dateRange(snapshot.today, addDays(end, -1))
      .map((d) => ({ info: dayInfo(d, snapshot), load: dayLoadMinutes(d, snapshot), budget: dayBudgetMinutes(d, snapshot) }))
      .filter((d) => d.budget > d.load && !revisions.has(d.info.date))
      .slice(0, count)
      .map((d) => ({ date: d.info.date, type: d.info.dayType, loadMinutes: d.load, budgetMinutes: d.budget, roomMinutes: d.budget - d.load, homework_allowed: isCategoryAllowed('homework', d.info.dayType) }))
    return ok({ days })
  }
})

export const getExamScope = defineTool({
  name: 'get_exam_scope',
  kind: 'read',
  description:
    'Full scope of an exam: its details and every linked exam_prep topic/session (id, date, topic, status, overdue flag, and notes preview). Pass exam_id or subject (picks the nearest upcoming exam for that subject).',
  schema: z.object({
    exam_id: z.number().int().positive().optional().describe('Exam id from get_exams or context'),
    subject: z.string().trim().min(1).max(60).optional().describe('Subject name if exam_id is not known')
  }),
  run: ({ exam_id, subject }, { snapshot }) => {
    if (exam_id == null && !subject) return fail('missing_filter', 'Provide exam_id or subject.')
    const exam =
      exam_id != null
        ? examById(exam_id, snapshot.exams)
        : snapshot.exams
            .filter((e) => e.subject.toLowerCase() === subject!.toLowerCase() && e.examDate >= snapshot.today)
            .sort((a, b) => a.examDate.localeCompare(b.examDate))[0] ??
          snapshot.exams
            .filter((e) => e.subject.toLowerCase() === subject!.toLowerCase())
            .sort((a, b) => b.examDate.localeCompare(a.examDate))[0]

    if (!exam) return fail('exam_not_found', exam_id != null ? `No exam with id ${exam_id}.` : `No exam found for subject "${subject}".`)

    const prep = snapshot.items
      .filter((i) => i.examId === exam.id && i.category === 'exam_prep')
      .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id)

    const done = prep.filter((i) => i.status === 'done').length
    const pending = prep.filter((i) => i.status === 'pending').length
    const parked = prep.filter((i) => i.status === 'spillover').length
    const overdue = prep.filter((i) => isOverdue(i, snapshot.today)).length

    return ok({
      exam: {
        id: exam.id,
        subject: exam.subject,
        title: exam.title,
        date: exam.examDate,
        days_left: daysBetween(snapshot.today, exam.examDate),
        is_past: exam.examDate < snapshot.today
      },
      summary: {
        total: prep.length,
        done,
        pending,
        parked,
        overdue,
        completion_pct: prep.length > 0 ? Math.round((done / prep.length) * 100) : 0
      },
      topics: prep.map((i) => ({
        id: i.id,
        date: i.scheduledDate,
        topic: i.topicOrSection,
        status: i.status,
        overdue: isOverdue(i, snapshot.today),
        has_notes: Boolean(i.notes?.trim()),
        notes_preview: notesPreview(i.notes)
      }))
    })
  }
})

export const getSubjectDetails = defineTool({
  name: 'get_subject_details',
  kind: 'read',
  description:
    'Everything about one subject: whether it is in the student profile, upcoming/past exams, all study items (homework, next_day_prep, exam_prep) with statuses and notes previews, and completion stats.',
  schema: z.object({
    subject: z.string().trim().min(1).max(60).describe('Subject name, e.g. "Maths" or "Biologie"')
  }),
  run: ({ subject }, { snapshot, profile }) => {
    const key = subject.toLowerCase()
    const inProfile = profile.subjects.some((s) => s.toLowerCase() === key)
    const exams = snapshot.exams
      .filter((e) => e.subject.toLowerCase() === key)
      .sort((a, b) => a.examDate.localeCompare(b.examDate))
      .map((e) => {
        const prep = snapshot.items.filter((i) => i.examId === e.id && i.category === 'exam_prep')
        return {
          id: e.id,
          title: e.title,
          date: e.examDate,
          days_left: daysBetween(snapshot.today, e.examDate),
          is_upcoming: e.examDate >= snapshot.today,
          prep_done: prep.filter((i) => i.status === 'done').length,
          prep_total: prep.length
        }
      })

    const items = snapshot.items
      .filter((i) => i.subject.toLowerCase() === key)
      .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id)

    const done = items.filter((i) => i.status === 'done').length
    const pending = items.filter((i) => i.status === 'pending').length
    const parked = items.filter((i) => i.status === 'spillover').length
    const overdue = items.filter((i) => isOverdue(i, snapshot.today)).length

    return ok({
      subject,
      in_profile: inProfile,
      stats: {
        total: items.length,
        done,
        pending,
        parked,
        overdue,
        completion_pct: items.length > 0 ? Math.round((done / items.length) * 100) : 0
      },
      exams,
      items: items.map((i) => ({
        ...compactItem(i),
        overdue: isOverdue(i, snapshot.today),
        notes_preview: notesPreview(i.notes)
      }))
    })
  }
})

export const getProgress = defineTool({
  name: 'get_progress',
  kind: 'read',
  description:
    'Overall study progress so far: current study streak, today completion, last 7/14 days completed vs planned, per-subject breakdown, upcoming exam readiness, and parked spillover backlog.',
  schema: z.object({}),
  run: (_args, { snapshot, profile }) => {
    const { today, items, exams, overrides } = snapshot
    const streak = computeStreak(items, today, overrides)

    const todayItems = itemsOn(today, items).filter(countsTowardCap)
    const todayRequired = todayItems.filter(isRequired)
    const todayDoneRequired = todayRequired.filter((i) => i.status === 'done').length

    const windowStats = (days: number) => {
      const start = addDays(today, -(days - 1))
      const inWindow = items.filter((i) => i.scheduledDate >= start && i.scheduledDate <= today && countsTowardCap(i))
      const done = inWindow.filter((i) => i.status === 'done').length
      return {
        from: start,
        to: today,
        total: inWindow.length,
        done,
        completion_pct: inWindow.length > 0 ? Math.round((done / inWindow.length) * 100) : 0
      }
    }

    const subjectNames = [...new Set([...profile.subjects, ...items.map((i) => i.subject), ...exams.map((e) => e.subject)])]
    const bySubject = subjectNames
      .map((subj) => {
        const subItems = items.filter((i) => i.subject.toLowerCase() === subj.toLowerCase())
        const done = subItems.filter((i) => i.status === 'done').length
        const pending = subItems.filter((i) => i.status === 'pending').length
        const overdue = subItems.filter((i) => isOverdue(i, today)).length
        const parked = subItems.filter((i) => i.status === 'spillover').length
        return {
          subject: subj,
          total: subItems.length,
          done,
          pending,
          overdue,
          parked,
          completion_pct: subItems.length > 0 ? Math.round((done / subItems.length) * 100) : 0
        }
      })
      .filter((s) => s.total > 0)

    const upcomingExams = exams
      .filter((e) => e.examDate >= today)
      .sort((a, b) => a.examDate.localeCompare(b.examDate))
      .map((e) => {
        const prep = items.filter((i) => i.examId === e.id && i.category === 'exam_prep')
        const done = prep.filter((i) => i.status === 'done').length
        return {
          id: e.id,
          subject: e.subject,
          title: e.title,
          date: e.examDate,
          days_left: daysBetween(today, e.examDate),
          done,
          total: prep.length,
          readiness_pct: prep.length > 0 ? Math.round((done / prep.length) * 100) : 0
        }
      })

    const parkedItems = items.filter((i) => i.status === 'spillover')

    return ok({
      today,
      streak_days: streak,
      today_progress: {
        required_done: todayDoneRequired,
        required_total: todayRequired.length,
        day_complete: isDayComplete(today, items.filter((i) => countsTowardCap(i) && isRequired(i)))
      },
      last_7_days: windowStats(7),
      last_14_days: windowStats(14),
      overdue_count: overdueItems(snapshot).length,
      parked_count: parkedItems.length,
      by_subject: bySubject,
      upcoming_exams: upcomingExams
    })
  }
})

export const getItemNotes = defineTool({
  name: 'get_item_notes',
  kind: 'read',
  description:
    'Read study notes written by the student. Pass item_id to read one item\'s notebook, or subject/query to find items that have notes.',
  schema: z.object({
    item_id: z.number().int().positive().optional().describe('Specific study item id'),
    subject: z.string().trim().min(1).max(60).optional().describe('Filter notes by subject'),
    query: z.string().trim().min(1).max(80).optional().describe('Search text in topic or notes')
  }),
  run: ({ item_id, subject, query }, { snapshot }) => {
    if (item_id != null) {
      const it = snapshot.items.find((i) => i.id === item_id)
      if (!it) return fail('not_found', `No study item with id ${item_id}.`)
      const raw = (it.notes ?? '').trim()
      return ok({
        item: compactItem(it),
        notes: raw.length > MAX_NOTES_RETURNED ? `${raw.slice(0, MAX_NOTES_RETURNED - 1)}…` : raw,
        truncated: raw.length > MAX_NOTES_RETURNED
      })
    }

    const q = query?.toLowerCase()
    const subj = subject?.toLowerCase()
    const matches = snapshot.items
      .filter((i) => Boolean(i.notes?.trim()))
      .filter((i) => !subj || i.subject.toLowerCase() === subj)
      .filter((i) => !q || i.topicOrSection.toLowerCase().includes(q) || i.notes.toLowerCase().includes(q))
      .sort((a, b) => b.scheduledDate.localeCompare(a.scheduledDate) || b.id - a.id)
      .slice(0, 10)
      .map((i) => ({
        ...compactItem(i),
        notes_preview: notesPreview(i.notes)
      }))

    return ok({ count: matches.length, items: matches })
  }
})
