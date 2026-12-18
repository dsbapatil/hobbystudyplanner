import { z } from 'zod'
import { addDays, dateRange, daysBetween } from '../../../shared/utils/dates'
import { countsTowardCap, dayInfo, examById, isDayComplete, isOverdue, isRequired, itemsOn, overdueItems } from '../../../shared/utils/rules'
import { DEFAULT_ITEM_MINUTES, dayBudgetMinutes, dayLoadMinutes, revisionDates } from '../../../shared/utils/workload'
import { computeStreak } from '../../../shared/utils/streak'
import type { StudyItem } from '../../../shared/types/planner'
import { defineTool, fail, isoDateArg, ok } from './define'

const MAX_RANGE_DAYS = 31
const DEFAULT_RANGE_DAYS = 7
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
  ...(i.pinned ? { pinned: true } : {}),
  ...(i.notes.trim() ? { notes: i.notes.trim().slice(0, 300) } : {})
})

export const getSchedule = defineTool({
  name: 'get_schedule',
  kind: 'read',
  description:
    'Days between from and to (inclusive, max 31 days; default: today and the 6 days after it) with day type, loadMinutes (pending work) vs budgetMinutes (the day\'s soft study budget; 0 = rest day), whether it is a revision_day, and the items on each day (with id, est_minutes, notes, exam_id). Look at this before adding or moving anything onto a date. A lighter day has loadMinutes under budgetMinutes, a budgetMinutes that is not 0 and is not a revision_day. Homework and exam_prep fit any day type; next_day_prep fits school days and weekends (not vacation days). A pinned item is where the student insisted it should be: never move it on your own. There is no hard limit per day: a heavier day is allowed but should be avoided. The result also always has overdue: every pending item whose date has passed, whatever from/to are (call with {} for "what is overdue?"). Only exam_prep is reschedulable; overdue homework and next_day_prep are parked automatically by the app.',
  schema: z.object({
    from: isoDateArg.optional().describe('First date, YYYY-MM-DD (default: today)'),
    to: isoDateArg.optional().describe('Last date, YYYY-MM-DD (default: from + 6 days)')
  }),
  run: (args, { snapshot }) => {
    const from = args.from ?? snapshot.today
    const to = args.to ?? addDays(from, DEFAULT_RANGE_DAYS - 1)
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
    const overdue = overdueItems(snapshot).map((i) => ({
      ...compactItem(i),
      reschedulable: i.category === 'exam_prep',
      exam_date: examById(i.examId, snapshot.exams)?.examDate ?? null
    }))
    return ok({ today: snapshot.today, overdue, days })
  }
})

export const getExams = defineTool({
  name: 'get_exams',
  kind: 'read',
  description:
    'Two modes. Without arguments: all upcoming exams (today or later) with ids, preparation progress (done / total exam_prep items) and the list of each exam\'s study items with ids. With exam_id or subject: the full scope of that one exam: its details, a summary and every linked exam_prep topic/session (id, date, topic, status, overdue flag, and notes preview). subject picks the nearest upcoming exam for that subject, or the most recent past one if none is upcoming; exam_id wins if both are given.',
  schema: z.object({
    exam_id: z.number().int().positive().optional().describe('Exam id from get_exams or context, for the full scope of that exam'),
    subject: z.string().trim().min(1).max(60).optional().describe('Subject name if exam_id is not known, for the full scope of that subject\'s exam')
  }),
  run: ({ exam_id, subject }, { snapshot }) => {
    if (exam_id == null && !subject) {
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
