import { z } from 'zod'
import type { IsoDate, ItemMove, ProposedChange, ReshuffleOption, ScheduleSnapshot, StudyItem, UiText } from '../../../shared/types/planner'
import { MAX_CHANGES, planChange, validateChanges } from '../../../shared/utils/changes'
import { summarizeChange, summarizeMoveForRoom } from '../../../shared/utils/change-summary'
import { CROWDED, dayImpact, impactAdvice, lighterDays, touchedDates, type DayImpact } from '../../../shared/utils/day-impact'
import { addDays, daysBetween } from '../../../shared/utils/dates'
import { defaultNewItemMinutes, planWithRevision, revisionMinutes } from '../../../shared/utils/exam-plan'
import { isRevisionName } from '../../../shared/utils/workload'
import { buildReshuffleOptions } from '../../../shared/utils/reshuffle'
import { checkPlacement, examById, effectiveDayType, itemsOn, countsTowardCap } from '../../../shared/utils/rules'
import { findFirstFreeDate, reserve } from '../../../shared/utils/slots'
import { sanitizeDraft } from '../../../shared/utils/surface'
import { defineTool, fail, isoDateArg, ok } from './define'

const MAX_TOPICS = 30
const MAX_LIGHTEN_MOVES = 2

const text = (s: string) => s.trim().replace(/\s+/g, ' ')

export const proposeExamPlan = defineTool({
  name: 'propose_exam_plan',
  kind: 'propose',
  description:
    'Propose a study plan for a new exam. You only supply the ordered topic list (one study session of about 40 minutes each); code assigns the dates (preferring lighter days, avoiding rest days and revision days) so the day types and the exam deadline are respected. Shows a draft the student must save.',
  schema: z.object({
    subject: z.string().min(1).max(60),
    title: z.string().min(1).max(80).describe('e.g. "Chapter 4 test"'),
    exam_date: isoDateArg.describe('Exam date, YYYY-MM-DD, after today'),
    topics: z.array(z.string().min(1).max(120)).min(1).max(MAX_TOPICS).describe('Ordered study topics, one per session')
  }),
  run: ({ subject, title, exam_date, topics }, { snapshot, profile }) => {
    if (exam_date <= snapshot.today) {
      return fail('exam_not_in_future', `Exam date must be after today (${snapshot.today}). Ask the student for the right date.`)
    }
    const clean = [...new Set(topics.map(text).filter(Boolean))]
    if (clean.length === 0) return fail('no_topics', 'Provide at least one topic')
    const draft = sanitizeDraft(
      planWithRevision(clean, { subject: text(subject), title: text(title), examDate: exam_date }, snapshot, profile.locale),
      snapshot
    )
    const unscheduled = draft.items.filter((i) => !i.scheduledDate).length
    return {
      result: {
        ok: true,
        days_until_exam: daysBetween(snapshot.today, exam_date),
        scheduled: draft.items.length - unscheduled,
        unscheduled,
        ...(draft.displaced?.length ? { will_move_to_make_room: draft.displaced.map((d) => ({ topic: d.topic, from: d.fromDate, to: d.toDate })) } : {}),
        items: draft.items.map((i) => ({ topic: i.topicOrSection, date: i.scheduledDate })),
        note:
          unscheduled > 0
            ? 'Some topics have no allowed day before the exam. Tell the student plainly; they can pick a day themselves, drop topics or move the exam prep elsewhere.'
            : 'Draft ready. Not saved: the student must review and save it.'
      },
      proposal: { intent: 'plan_exam', targetMode: 'exam_planning', payload: { syllabusDraft: draft } }
    }
  }
})

export const proposeReshuffle = defineTool({
  name: 'propose_reshuffle',
  kind: 'propose',
  description:
    'Build 2-3 deterministic options (fill the lightest next days, spread out, park) for overdue exam_prep items. Optionally restrict to item_ids. Homework and next_day_prep are never moved. The student picks an option and presses Apply.',
  schema: z.object({ item_ids: z.array(z.number().int()).max(40).optional() }),
  run: ({ item_ids }, { snapshot }) => {
    const options = buildReshuffleOptions(snapshot, { itemIds: item_ids })
    const ignored = (item_ids ?? []).filter((id) => {
      const it = snapshot.items.find((i) => i.id === id)
      return !it || it.category !== 'exam_prep' || it.status === 'done'
    })
    if (options.length === 0) {
      return { result: { ok: true, options: [], ignored_item_ids: ignored, note: 'Nothing to reshuffle: no overdue exam_prep items (homework is never moved).' } }
    }
    const targetItemIds = [...new Set(options.flatMap((o) => o.moves.map((m) => m.itemId)))]
    return {
      result: {
        ok: true,
        ignored_item_ids: ignored,
        options: options.map((o) => ({
          id: o.id,
          strategy: o.strategy,
          placed: o.moves.filter((m) => m.newStatus === 'pending').length,
          parked: o.moves.filter((m) => m.newStatus === 'spillover').length,
          moves: o.moves.map((m) => ({ item_id: m.itemId, new_date: m.newDate ?? null, status: m.newStatus })),
          unplaced_item_ids: o.unplacedItemIds
        })),
        note: 'Options shown to the student as cards. Describe the differences briefly; do not list every move.'
      },
      proposal: { intent: 'reshuffle', targetMode: 'behind_schedule', payload: { reshuffleOptions: options, targetItemIds } }
    }
  }
})

export const proposeItem = defineTool({
  name: 'propose_item',
  kind: 'propose',
  description:
    'Pre-check a single new study item against the rules (past dates, no homework/next_day_prep on vacation days, exam deadline) and look at the impact on that day (impact). There is no hard per-day limit: if the day gets too heavy you get advice and lighter_days, and the proposal is still made; you decide from context. To make room, call propose_changes instead (add_item plus update_item moves), or ask the student first. A revision session defaults to about 120 minutes. If allowed it becomes a proposal the student confirms; if not, you get the reason and alternative dates.',
  schema: z.object({
    date: isoDateArg,
    subject: z.string().min(1).max(60),
    category: z.enum(['homework', 'next_day_prep', 'exam_prep']),
    topic: z.string().min(1).max(120),
    exam_id: z.number().int().optional().describe('For exam_prep: the exam id (default: the next exam of that subject)'),
    est_minutes: z.number().int().min(15).max(240).optional().describe('Estimated minutes (default 40; a revision session defaults to about 120)')
  }),
  run: ({ date, subject, category, topic, exam_id, est_minutes }, { snapshot }) => {
    let examId: number | null = null
    if (category === 'exam_prep') {
      const exam =
        exam_id != null
          ? examById(exam_id, snapshot.exams)
          : snapshot.exams
              .filter((e) => e.subject.toLowerCase() === subject.trim().toLowerCase() && e.examDate > snapshot.today)
              .sort((a, b) => a.examDate.localeCompare(b.examDate))[0]
      if (!exam) return fail('exam_missing', 'exam_prep needs an existing exam. Use propose_exam_plan for a new exam.')
      examId = exam.id
    }
    const input = { category, examId }
    const check = checkPlacement(input, date, snapshot)
    if (!check.ok) {
      const alt = findFirstFreeDate(input, snapshot, { from: date > snapshot.today ? date : snapshot.today })
      return fail(check.error!, explainPlacementError(check.error!, category, date, snapshot.overrides), {
        day_type: effectiveDayType(date, snapshot.overrides),
        next_possible_date: alt
      })
    }
    const estMinutes = est_minutes ?? defaultNewItemMinutes(topic, date, snapshot)
    const created: StudyItem = { id: -1, scheduledDate: date, subject: text(subject), category, topicOrSection: text(topic), status: 'pending', examId, notes: '', estMinutes }
    const after: ScheduleSnapshot = { ...snapshot, items: [...snapshot.items, created] }
    const impact = dayImpact([date], snapshot, after)
    const crowded = impact.some((d) => CROWDED.includes(d.status))
    const advice = impactAdvice(impact)
    return {
      result: {
        ok: true,
        item: { date, subject: text(subject), category, topic: text(topic), exam_id: examId },
        impact: impact.map(impactForModel),
        ...(advice
          ? {
              advice: `${advice} (With propose_item nothing can move: to make room call propose_changes instead, or ask.)`,
              lighter_days: lighterDays(after, examById(examId, snapshot.exams)?.examDate ?? addDays(snapshot.today, 14))
            }
          : {}),
        note: 'Allowed. Not saved: the student must confirm.'
      },
      proposal: { intent: 'add_item', proposedItem: { date, subject: text(subject), category, topicOrSection: text(topic), examId, estMinutes } }
    }
  }
})

/** snake_case view of a day impact for the model. */
function impactForModel(d: DayImpact) {
  return {
    date: d.date,
    status: d.status,
    items_before: d.itemsBefore,
    items_after: d.itemsAfter,
    minutes_before: d.minutesBefore,
    minutes_after: d.minutesAfter,
    budget_minutes: d.budgetMinutes,
    movable_items: d.movableItems.map((m) => ({ item_id: m.id, subject: m.subject, topic: m.topic, est_minutes: m.estMinutes }))
  }
}

function explainPlacementError(error: string, category: string, date: IsoDate, overrides: import('../../../shared/types/planner').CalendarDayOverride[]): string {
  switch (error) {
    case 'in_past':
      return 'That date is in the past.'
    case 'category_not_allowed':
      return `${category} is not allowed on vacation days; ${date} is a ${effectiveDayType(date, overrides)} day.`
    case 'after_exam_deadline':
      return 'Exam prep must be strictly before the exam date.'
    default:
      return 'Not allowed by the planning rules.'
  }
}

const LIGHTEN_TEXT: Record<'en' | 'nl', { title: string; desc: (n: number) => string }> = {
  en: { title: 'Lighten the day', desc: (n) => `Move ${n} study session${n === 1 ? '' : 's'} to a later day` },
  nl: { title: 'Maak de dag lichter', desc: (n) => `Verplaats ${n} studiesessie${n === 1 ? '' : 's'} naar een latere dag` }
}

export const proposeLightenDay = defineTool({
  name: 'propose_lighten_day',
  kind: 'propose',
  description:
    'Lighten a day by moving 1-2 of its pending exam_prep items to lighter later days (before their exam). Never moves homework or next_day_prep. Returns one option the student can apply.',
  schema: z.object({ date: isoDateArg.describe('The day to lighten, usually today') }),
  run: ({ date }, { snapshot, profile }) => {
    if (date < snapshot.today) return fail('in_past', 'Cannot lighten a day in the past.')
    const day = itemsOn(date, snapshot.items).filter((i) => countsTowardCap(i) && i.status === 'pending')
    const movable = day.filter((i) => i.category === 'exam_prep')
    if (movable.length === 0) {
      return {
        result: {
          ok: true,
          moved: 0,
          note: day.length
            ? 'This day only has homework or next_day_prep, which are fixed and cannot be moved. Suggest doing the easiest first, a short break, or skipping optional prep.'
            : 'Nothing is planned on this day.'
        }
      }
    }
    // Move the sessions whose exam is furthest away first: they have the most room.
    const ordered = [...movable].sort((a, b) => (examById(b.examId, snapshot.exams)?.examDate ?? '').localeCompare(examById(a.examId, snapshot.exams)?.examDate ?? '') || a.id - b.id)
    const reserved = new Map<IsoDate, number>()
    const moves: ItemMove[] = []
    for (const it of ordered) {
      if (moves.length >= MAX_LIGHTEN_MOVES) break
      const target = findFirstFreeDate({ category: it.category, examId: it.examId, itemId: it.id }, snapshot, { from: addDays(date, 1), reserved })
      if (!target) continue
      reserve(reserved, target)
      moves.push({ itemId: it.id, newDate: target, newStatus: 'pending' })
    }
    if (moves.length === 0) {
      return { result: { ok: true, moved: 0, note: 'No lighter day before the exams to move anything to. Be honest about it; do not propose skipping.' } }
    }
    const t = LIGHTEN_TEXT[profile.locale]
    const option: ReshuffleOption = {
      id: 'lighten',
      strategy: 'custom',
      title: { text: t.title } satisfies UiText,
      description: { text: t.desc(moves.length) } satisfies UiText,
      moves,
      unplacedItemIds: []
    }
    return {
      result: {
        ok: true,
        moved: moves.length,
        moves: moves.map((m) => {
          const it = snapshot.items.find((i) => i.id === m.itemId)!
          return { item_id: m.itemId, subject: it.subject, topic: it.topicOrSection, from: it.scheduledDate, to: m.newDate }
        }),
        note: 'One option shown to the student. Not applied until they press Apply.'
      },
      proposal: { intent: 'lighten_today', targetMode: 'behind_schedule', payload: { reshuffleOptions: [option], targetItemIds: moves.map((m) => m.itemId) } }
    }
  }
})

export const proposeUpdateSubjects = defineTool({
  name: 'propose_update_subjects',
  kind: 'propose',
  description:
    'Propose updating the student\'s subject list (add subjects, remove subjects, or replace the entire list). Does not save directly: shows the student a confirmation card to press Save.',
  schema: z.object({
    add: z.array(z.string().min(1).max(60)).max(20).optional().describe('Subjects to add to the current list'),
    remove: z.array(z.string().min(1).max(60)).max(20).optional().describe('Subjects to remove from the current list'),
    replace_all: z.array(z.string().min(1).max(60)).min(1).max(30).optional().describe('Replace the whole subject list with these subjects')
  }),
  run: ({ add, remove, replace_all }, { profile }) => {
    if (!add?.length && !remove?.length && !replace_all?.length) {
      return fail('nothing_requested', 'Specify at least one of add, remove, or replace_all.')
    }

    const dedupe = (list: string[]): string[] => {
      const seen = new Set<string>()
      const out: string[] = []
      for (const raw of list) {
        const clean = text(raw)
        if (!clean) continue
        const key = clean.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        out.push(clean)
      }
      return out.slice(0, 30)
    }

    const current = dedupe(profile.subjects)
    let next: string[]
    if (replace_all && replace_all.length > 0) {
      next = dedupe(replace_all)
    } else {
      const removeSet = new Set((remove ?? []).map((s) => text(s).toLowerCase()))
      const kept = current.filter((s) => !removeSet.has(s.toLowerCase()))
      next = dedupe([...kept, ...(add ?? [])])
    }

    if (next.length === 0) {
      return fail('empty_subjects', 'Keep at least one subject in the list.')
    }

    const currentLower = new Set(current.map((s) => s.toLowerCase()))
    const nextLower = new Set(next.map((s) => s.toLowerCase()))
    const added = next.filter((s) => !currentLower.has(s.toLowerCase()))
    const removed = current.filter((s) => !nextLower.has(s.toLowerCase()))

    return {
      result: {
        ok: true,
        subjects: next,
        added,
        removed,
        note: 'Proposed subject list ready. Not saved yet: the student must press Save.'
      },
      proposal: { intent: 'update_subjects', proposedSubjects: next }
    }
  }
})

// ---------- propose_changes: edit / delete / rename / reschedule / notes / day settings ----------

const CHANGE_OPS = ['add_item', 'update_item', 'delete_item', 'update_exam', 'delete_exam', 'set_day', 'rename_subject', 'add_exam_topics'] as const

// One flat object per op (instead of a discriminated union): simpler, more robust function declarations for Gemini.
const opSchema = z.object({
  op: z.enum(CHANGE_OPS),
  item_id: z.number().int().optional().describe('update_item / delete_item: id of the item (from get_schedule or get_exams)'),
  exam_id: z.number().int().optional().describe('add_item (exam_prep), update_item (link to this exam), update_exam, delete_exam, add_exam_topics: exam id (from get_exams)'),
  clear_exam: z.boolean().optional().describe('update_item: true to unlink the item from its exam (only for homework / next_day_prep)'),
  date: isoDateArg.optional().describe('add_item: the day. update_item: the NEW day (homework never moves)'),
  topic: z.string().min(1).max(120).optional().describe('add_item: topic. update_item: the new topic text'),
  subject: z.string().min(1).max(60).optional().describe('add_item / update_item / update_exam: subject'),
  category: z.enum(['homework', 'next_day_prep', 'exam_prep']).optional().describe('add_item / update_item: category'),
  notes: z.string().max(4000).optional().describe('add_item / update_item: the full new notes text (replaces the old notes)'),
  status: z.enum(['pending', 'done', 'spillover']).optional().describe('update_item: new status'),
  title: z.string().min(1).max(120).optional().describe('update_exam: new title'),
  exam_date: isoDateArg.optional().describe('update_exam: new exam date'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('update_exam: color like #3b82f6'),
  topics: z.array(z.string().min(1).max(120)).max(MAX_TOPICS).optional().describe('add_exam_topics: ordered topics to add to the exam; code assigns the dates'),
  start_date: isoDateArg.optional().describe('set_day: first day'),
  end_date: isoDateArg.optional().describe('set_day: last day (default: start_date)'),
  day_type: z.enum(['school', 'weekend', 'vacation']).optional().describe('set_day: new day type'),
  max_slots: z.number().int().min(0).max(20).optional().describe('set_day: planned study sessions that day (about 40 minutes each, the day\'s soft budget; 0 = rest day)'),
  est_minutes: z.number().int().min(15).max(240).optional().describe('add_item: estimated minutes (default 40; a revision session defaults to about 120)'),
  from: z.string().min(1).max(60).optional().describe('rename_subject: current subject name'),
  to: z.string().min(1).max(60).optional().describe('rename_subject: new subject name')
})
type Op = z.infer<typeof opSchema>

const ERROR_TEXT: Record<string, string> = {
  in_past: 'That date is in the past.',
  homework_fixed: 'Homework is fixed to its own day and cannot be moved.',
  category_not_allowed: 'Homework and next_day_prep are not allowed on vacation days.',
  after_exam_deadline: 'Exam prep must be strictly before the exam date.',
  exam_missing: 'exam_prep needs an existing exam (use an exam_id from get_exams).',
  not_found: 'No item or exam with that id. Look it up with get_schedule or get_exams.',
  nothing_to_update: 'The change does not change anything.',
  exam_in_past: 'The new exam date must not be in the past.',
  invalid_range: 'end_date is before start_date.',
  range_too_long: 'Date range is too long (max 366 days).',
  nothing_to_change: 'Old and new name are the same.',
  subject_not_found: 'No subject with that name was found.',
  too_many_changes: `At most ${MAX_CHANGES} changes per proposal. Split the request in parts.`,
  validation: 'A value is empty or out of range.',
  missing_field: 'A required field is missing for this op.'
}

class OpError extends Error {
  constructor(public code: string, message?: string) {
    super(message ?? ERROR_TEXT[code] ?? code)
  }
}

const need = <T>(v: T | undefined, name: string): T => {
  if (v === undefined) throw new OpError('missing_field', `Missing required field "${name}" for this op.`)
  return v
}

/** Maps one tool op (snake_case) to a ProposedChange body (without summary). add_exam_topics is expanded elsewhere. */
function toChangeBody(o: Op, snapshot: ScheduleSnapshot): Omit<ProposedChange, 'summary'> {
  switch (o.op) {
    case 'add_item': {
      const category = need(o.category, 'category')
      let examId: number | null = null
      let subject = need(o.subject, 'subject')
      if (category === 'exam_prep') {
        const exam =
          o.exam_id != null
            ? examById(o.exam_id, snapshot.exams)
            : snapshot.exams
                .filter((e) => e.subject.toLowerCase() === subject.trim().toLowerCase() && e.examDate > snapshot.today)
                .sort((a, b) => a.examDate.localeCompare(b.examDate))[0]
        if (!exam) throw new OpError('exam_missing')
        examId = exam.id
        subject = exam.subject
      }
      const date = need(o.date, 'date')
      const topic = text(need(o.topic, 'topic'))
      const estMinutes = o.est_minutes ?? (isRevisionName(topic) ? revisionMinutes(date, snapshot) : undefined)
      return { op: 'add_item', item: { date, subject: text(subject), category, topicOrSection: topic, examId, ...(o.notes ? { notes: o.notes } : {}), ...(estMinutes != null ? { estMinutes } : {}) } }
    }
    case 'update_item': {
      const patch: Extract<ProposedChange, { op: 'update_item' }>['patch'] = {}
      if (o.topic !== undefined) patch.topicOrSection = text(o.topic)
      if (o.date !== undefined) patch.scheduledDate = o.date
      if (o.notes !== undefined) patch.notes = o.notes
      if (o.subject !== undefined) patch.subject = text(o.subject)
      if (o.category !== undefined) patch.category = o.category
      if (o.exam_id !== undefined) patch.examId = o.exam_id
      else if (o.clear_exam) patch.examId = null
      if (o.status !== undefined) patch.status = o.status
      return { op: 'update_item', itemId: need(o.item_id, 'item_id'), patch }
    }
    case 'delete_item':
      return { op: 'delete_item', itemId: need(o.item_id, 'item_id') }
    case 'update_exam': {
      const patch: Extract<ProposedChange, { op: 'update_exam' }>['patch'] = {}
      if (o.title !== undefined) patch.title = text(o.title)
      if (o.subject !== undefined) patch.subject = text(o.subject)
      if (o.exam_date !== undefined) patch.examDate = o.exam_date
      if (o.color !== undefined) patch.color = o.color
      return { op: 'update_exam', examId: need(o.exam_id, 'exam_id'), patch }
    }
    case 'delete_exam':
      return { op: 'delete_exam', examId: need(o.exam_id, 'exam_id') }
    case 'set_day': {
      const startDate = need(o.start_date, 'start_date')
      return { op: 'set_day', startDate, endDate: o.end_date ?? startDate, ...(o.day_type ? { dayType: o.day_type } : {}), ...(o.max_slots !== undefined ? { maxSlots: o.max_slots } : {}) }
    }
    case 'rename_subject':
      return { op: 'rename_subject', from: text(need(o.from, 'from')), to: text(need(o.to, 'to')) }
    case 'add_exam_topics':
      throw new OpError('validation', 'add_exam_topics must be expanded before conversion')
  }
}

/** Nearest alternative date for a failed date-based change. */
function alternativeDate(body: Omit<ProposedChange, 'summary'>, snapshot: ScheduleSnapshot): IsoDate | null {
  if (body.op === 'add_item') {
    const { category, examId, date } = body.item
    return findFirstFreeDate({ category, examId }, snapshot, { from: date > snapshot.today ? date : snapshot.today })
  }
  if (body.op === 'update_item' && body.patch.scheduledDate) {
    const it = snapshot.items.find((i) => i.id === body.itemId)
    if (!it || it.category === 'homework') return null
    const category = body.patch.category ?? it.category
    const examId = category === 'exam_prep' ? (body.patch.examId !== undefined ? body.patch.examId : it.examId) : null
    return findFirstFreeDate({ category, examId, itemId: it.id }, snapshot, { from: body.patch.scheduledDate })
  }
  return null
}

export const proposeChanges = defineTool({
  name: 'propose_changes',
  kind: 'propose',
  description:
    `Propose edits to the plan: add/edit/delete study items (reschedule an exam_prep item, change topic, notes, subject, category, exam link or status), edit/delete exams, add topics to an exam's scope (add_exam_topics, code assigns dates), set day type / max sessions for a day or date range (vacation, rest day, light day), rename a subject. Up to ${MAX_CHANGES} ops, validated in order against the planning rules. The result includes impact for every day touched; if a day gets too heavy (over its minutes, a rest day, or a revision day with other exam prep) add update_item moves of exam_prep items to lighter days in the SAME proposal, or ask the student. Nothing is saved: the student must press Apply. Use ids from get_schedule / get_exams. On error you get the failing op index, a reason and (for dates) the next possible date.`,
  schema: z.object({ changes: z.array(opSchema).min(1).max(MAX_CHANGES).describe('Ops in the order they should apply') }),
  run: ({ changes }, { snapshot, profile }) => {
    const locale = profile.locale
    const proposed: ProposedChange[] = []
    const unplaced: Array<{ exam_id: number; topic: string }> = []
    const skipped: Array<{ exam_id: number; topic: string }> = []
    let working = snapshot
    let subjects: string[] | undefined = profile.subjects

    const reject = (opIndex: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
      fail(code, message, { op_index: opIndex, ...extra })

    const push = (body: Omit<ProposedChange, 'summary'>, opIndex: number) => {
      const change = { ...body, summary: summarizeChange(body, working, locale) } as ProposedChange
      if (proposed.length >= MAX_CHANGES) return reject(opIndex, 'too_many_changes', ERROR_TEXT.too_many_changes!)
      const planned = planChange(change, working, { subjects })
      if (!planned.ok) {
        const alt = alternativeDate(body, working)
        return reject(opIndex, planned.error, ERROR_TEXT[planned.error] ?? planned.error, {
          failed_op: body.op,
          ...(alt ? { next_possible_date: alt } : {}),
          note: 'Nothing was proposed. Explain the reason to the student and offer the alternative, or call again with a corrected list.'
        })
      }
      proposed.push(change)
      working = planned.snapshot
      if (planned.subjects) subjects = planned.subjects
      return null
    }

    for (let idx = 0; idx < changes.length; idx++) {
      const o = changes[idx]!
      try {
        if (o.op === 'add_exam_topics') {
          const exam = examById(need(o.exam_id, 'exam_id'), working.exams)
          if (!exam) return reject(idx, 'not_found', ERROR_TEXT.not_found!, { failed_op: o.op })
          const have = new Set(working.items.filter((i) => i.examId === exam.id).map((i) => i.topicOrSection.toLowerCase()))
          const seen = new Set<string>()
          for (const raw of need(o.topics, 'topics')) {
            const topic = text(raw)
            if (!topic || seen.has(topic.toLowerCase())) continue
            seen.add(topic.toLowerCase())
            if (have.has(topic.toLowerCase())) {
              skipped.push({ exam_id: exam.id, topic })
              continue
            }
            const date = findFirstFreeDate({ category: 'exam_prep', examId: exam.id }, working)
            if (!date) {
              unplaced.push({ exam_id: exam.id, topic })
              continue
            }
            const err = push({ op: 'add_item', item: { date, subject: exam.subject, category: 'exam_prep', topicOrSection: topic, examId: exam.id } }, idx)
            if (err) return err
          }
          continue
        }
        const err = push(toChangeBody(o, working), idx)
        if (err) return err
      } catch (e) {
        if (e instanceof OpError) return reject(idx, e.code, e.message, { failed_op: o.op })
        throw e
      }
    }

    if (proposed.length === 0) {
      return fail('nothing_placeable', 'No change could be proposed.', {
        unplaced_topics: unplaced,
        already_in_scope: skipped,
        note: 'There is no allowed day before the exam for these topics (or they already exist). Tell the student honestly; do not propose skipping rules.'
      })
    }
    // Safety net: the whole list must validate again from the original snapshot.
    const final = validateChanges(proposed, snapshot, { subjects: profile.subjects })
    if (!final.ok) return reject(final.index, final.error, ERROR_TEXT[final.error] ?? final.error)

    // A move off a day that receives something new in this proposal is "making room": say so in plain words.
    const addDates = new Set(proposed.flatMap((c) => (c.op === 'add_item' ? [c.item.date] : [])))
    for (const c of proposed) {
      if (c.op !== 'update_item' || !c.patch.scheduledDate) continue
      const orig = snapshot.items.find((i) => i.id === c.itemId)
      if (orig && addDates.has(orig.scheduledDate) && orig.scheduledDate !== c.patch.scheduledDate) {
        c.summary = summarizeMoveForRoom(orig.topicOrSection, c.patch.scheduledDate, locale)
      }
    }

    const impact = dayImpact(touchedDates(snapshot, working), snapshot, working)
    const advice = impactAdvice(impact)
    const limit = impact
      .filter((d) => CROWDED.includes(d.status))
      .flatMap((d) => d.movableItems.map((m) => examById(snapshot.items.find((i) => i.id === m.id)?.examId ?? null, snapshot.exams)?.examDate))
      .filter((d): d is IsoDate => !!d)
      .sort()
      .at(-1)

    return {
      result: {
        ok: true,
        count: proposed.length,
        changes: proposed.map((c) => ({ op: c.op, summary: c.summary })),
        impact: impact.map(impactForModel),
        ...(advice ? { advice, lighter_days: lighterDays(working, limit ?? addDays(snapshot.today, 14)) } : {}),
        ...(unplaced.length ? { unplaced_topics: unplaced, unplaced_note: 'No allowed day before the exam for these topics. Tell the student.' } : {}),
        ...(skipped.length ? { already_in_scope: skipped } : {}),
        note: 'Shown to the student as a list to review. NOT applied until they press Apply.'
      },
      proposal: { intent: 'edit_plan', proposedChanges: proposed }
    }
  }
})
