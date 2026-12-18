import { z } from 'zod'
import type { IsoDate, ItemMove, ProposedChange, ReshuffleOption, ScheduleSnapshot, StudentProfile, StudyItem, UiText } from '../../../shared/types/planner'
import type { ToolContext, ToolOutcome } from '../types'
import { WEEKDAY_KEYS } from '../../../shared/types/planner'
import { isOverridable, MAX_CHANGES, planChange, planChanges } from '../../../shared/utils/changes'
import { newlyFullDays } from '../../../shared/utils/agenda'
import { validateCondition } from '../../../shared/utils/agenda-rules'
import { MAX_SCHEDULE_CHANGES, propose, type AgendaOption, type AgendaWarning, type ProposeParams, type ProposeResult } from '../../../shared/utils/engine'
import { summarizeChange, summarizeMoveForRoom } from '../../../shared/utils/change-summary'
import { constraintsSchema } from '../../../shared/utils/changes-schema'
import { dayImpact, impactAdvice, lighterDays, touchedDates, type DayImpact } from '../../../shared/utils/day-impact'
import { addDays, daysBetween } from '../../../shared/utils/dates'
import { defaultNewItemMinutes, planWithRevision } from '../../../shared/utils/exam-plan'
import { isRevisionName } from '../../../shared/utils/workload'
import { buildReshuffleOptions } from '../../../shared/utils/reshuffle'
import { examById, effectiveDayType, itemsOn, countsTowardCap } from '../../../shared/utils/rules'
import { findFirstFreeDate } from '../../../shared/utils/slots'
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
    const planned: StudyItem[] = draft.items.flatMap((i, k) => (i.scheduledDate ? [{ id: -(k + 1), scheduledDate: i.scheduledDate, subject: draft.subject, category: 'exam_prep' as const, topicOrSection: i.topicOrSection, status: 'pending' as const, examId: null, notes: '', estMinutes: i.estMinutes ?? 40 }] : []))
    const full = newlyFullDays(snapshot, { ...snapshot, items: [...snapshot.items, ...planned] })
    return {
      result: {
        ok: true,
        days_until_exam: daysBetween(snapshot.today, exam_date),
        scheduled: draft.items.length - unscheduled,
        unscheduled,
        ...(draft.displaced?.length ? { will_move_to_make_room: draft.displaced.map((d) => ({ topic: d.topic, from: d.fromDate, to: d.toDate })) } : {}),
        items: draft.items.map((i) => ({ topic: i.topicOrSection, date: i.scheduledDate })),
        agenda_check: {
          status: unscheduled > 0 ? 'doesnt_fit' : full.length ? 'tight' : 'clean',
          ...(full.length ? { days_that_get_too_full: full, next: 'It works but those days get heavy. Tell the student in a few words that it is a lot, and that they can drop a topic.' } : {})
        },
        note:
          unscheduled > 0
            ? 'Some topics have no allowed day before the exam. Tell the student plainly; they can pick a day themselves, drop topics or move the exam prep elsewhere.'
            : 'Draft ready. Not saved: the student must review and save it.'
      },
      proposal: { intent: 'plan_exam', targetMode: 'exam_planning', payload: { syllabusDraft: draft } }
    }
  }
})

/** find_options mode "catch_up": deterministic options for overdue exam_prep. */
export function catchUpOptions(item_ids: number[] | undefined, { snapshot }: ToolContext): ToolOutcome {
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

const LIGHTEN_TEXT: Record<'en' | 'nl', { title: string; desc: (n: number) => string }> = {
  en: { title: 'Lighten the day', desc: (n) => `Move ${n} study session${n === 1 ? '' : 's'} to a later day` },
  nl: { title: 'Maak de dag lichter', desc: (n) => `Verplaats ${n} studiesessie${n === 1 ? '' : 's'} naar een latere dag` }
}

/** find_options mode "lighten": move 1-2 pending exam_prep items off a day. */
export function lightenDay(date: IsoDate, { snapshot, profile }: ToolContext): ToolOutcome {
    if (date < snapshot.today) return fail('in_past', 'Cannot lighten a day in the past.')
    const day = itemsOn(date, snapshot.items).filter((i) => countsTowardCap(i) && i.status === 'pending')
    // A pinned item is where the student insisted it should be.
    const movable = day.filter((i) => i.category === 'exam_prep' && !i.pinned)
    if (movable.length === 0) {
      return {
        result: {
          ok: true,
          moved: 0,
          note: day.some((i) => i.category === 'exam_prep')
            ? 'The student put the study work on this day themselves (pinned), so it is not moved. Suggest doing the easiest first or a short break.'
            : day.length
              ? 'This day only has homework or next_day_prep, which are fixed and cannot be moved. Suggest doing the easiest first, a short break, or skipping optional prep.'
              : 'Nothing is planned on this day.'
        }
      }
    }
    // Move the sessions whose exam is furthest away first: they have the most room.
    const ordered = [...movable].sort((a, b) => (examById(b.examId, snapshot.exams)?.examDate ?? '').localeCompare(examById(a.examId, snapshot.exams)?.examDate ?? '') || a.id - b.id)
    const placed = new Map<number, IsoDate>()
    const moves: ItemMove[] = []
    for (const it of ordered) {
      if (moves.length >= MAX_LIGHTEN_MOVES) break
      const target = findFirstFreeDate({ category: it.category, examId: it.examId, itemId: it.id }, snapshot, { from: addDays(date, 1), placed })
      if (!target) continue
      placed.set(it.id, target)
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

/** The update_subjects op: a new subject list for the profile. It gets its own proposal (and card), so it never mixes with plan changes. */
function proposeSubjectList({ add, remove, replace_all }: { add?: string[]; remove?: string[]; replace_all?: string[] }, profile: StudentProfile): ToolOutcome {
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

// ---------- propose_changes: edit / delete / rename / reschedule / notes / day settings ----------

const CHANGE_OPS = ['add_item', 'update_item', 'delete_item', 'update_exam', 'delete_exam', 'set_day', 'rename_subject', 'add_exam_topics', 'add_commitment', 'delete_commitment', 'set_constraints', 'set_rule', 'remove_rule', 'update_subjects'] as const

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
  to: z.string().min(1).max(60).optional().describe('rename_subject: new subject name'),
  name: z.string().min(1).max(60).optional().describe('add_commitment: what it is, e.g. "Swimming"'),
  minutes: z.number().int().min(15).max(720).optional().describe('add_commitment: how much study time it takes away that day (include travel; default 60)'),
  weekday: z.number().int().min(0).max(6).optional().describe('add_commitment: weekly activity, 0 = Sunday, 1 = Monday ... 6 = Saturday. For a one-off use date instead'),
  commitment_id: z.number().int().optional().describe('delete_commitment: id from the "Activities" list in the context'),
  add: z.array(z.string().min(1).max(60)).max(20).optional().describe('update_subjects: subjects to add to the current list'),
  remove: z.array(z.string().min(1).max(60)).max(20).optional().describe('update_subjects: subjects to remove from the current list'),
  replace_all: z.array(z.string().min(1).max(60)).min(1).max(30).optional().describe('update_subjects: replace the whole subject list with these subjects'),
  constraints: constraintsSchema.optional().describe('set_constraints: only the engine settings that change for this student. school/weekend/vacation/mon..sun = sessions of about 40 minutes that kind of day holds (0 = never study then). revisionMinutes = length of the revision before a test. oneSubjectPerDay = 1 or 0.'),
  action: z.enum(['never', 'avoid', 'prefer']).optional().describe('set_rule: never = not on such a day, avoid = rather not, prefer = rather yes'),
  condition: z.string().max(500).optional().describe('set_rule: when the rule applies, in the rule expression language, e.g. task.subject == "Maths" and day.weekday == "fri"'),
  remark: z.string().max(240).optional().describe('set_rule: the rule in a few words for the student, in their language, e.g. "No Maths on Fridays"'),
  rule_id: z.number().int().optional().describe('remove_rule: id from "The student\'s own planning rules" in the context')
})
type Op = z.infer<typeof opSchema>

/** Limits for this one request ("not Saturday"). Never saved. */
const paramsSchema = z.object({
  exclude_dates: z.array(isoDateArg).max(366).optional().describe('dates nothing may be planned on'),
  exclude_weekdays: z.array(z.enum(WEEKDAY_KEYS)).max(7).optional().describe('weekdays nothing may be planned on: mon tue wed thu fri sat sun'),
  max_minutes_per_day: z.number().int().min(0).max(1440).optional().describe('no day may get more study minutes than this')
})

function toProposeParams(p: z.infer<typeof paramsSchema> | undefined): ProposeParams {
  return {
    ...(p?.exclude_dates?.length ? { excludeDates: p.exclude_dates } : {}),
    ...(p?.exclude_weekdays?.length ? { excludeWeekdays: p.exclude_weekdays } : {}),
    ...(p?.max_minutes_per_day != null ? { maxMinutesPerDay: p.max_minutes_per_day } : {})
  }
}

/** The params as temporary rules, for the dates this tool picks itself (add_exam_topics). */
function withParamRules(snapshot: ScheduleSnapshot, p: ProposeParams): ScheduleSnapshot {
  const conditions = [
    ...(p.excludeDates ?? []).map((d) => `day.date == "${d}"`),
    ...(p.excludeWeekdays ?? []).map((d) => `day.weekday == "${d}"`),
    ...(p.maxMinutesPerDay != null ? [`day.minutes > ${p.maxMinutesPerDay}`] : [])
  ]
  if (!conditions.length) return snapshot
  return { ...snapshot, rules: [...(snapshot.rules ?? []), ...conditions.map((condition, n) => ({ id: -1000 - n, action: 'never' as const, condition, remark: '' }))] }
}

const WARNING_TEXT: Record<string, string> = {
  in_past: 'that day has already passed',
  homework_fixed: 'homework normally stays on its own day',
  category_not_allowed: 'next-day prep is normally not planned on a vacation day',
  after_exam_deadline: 'that is on or after the test',
  no_study_day: 'that is a day without studying',
  student_rule: "that breaks one of the student's own rules",
  doesnt_fit: 'not everything fits before the test',
  day_too_full: 'a day gets very full'
}

function warningForModel(w: AgendaWarning): string {
  const base = WARNING_TEXT[w.code] ?? w.code
  if ('text' in w.text) return `${base}: "${w.text.text}"`
  const p = w.text.params
  if (w.code === 'doesnt_fit' && p?.topic) return `${base}: "${p.topic}"`
  if (w.code === 'day_too_full' && p?.date) return `${base}: ${p.date}`
  return base
}

const NEXT: Record<ProposeResult['assessment']['status'], string> = {
  clean: 'Nothing else is affected.',
  fixed: 'The knock-on changes are added to the card by the engine. Do not add moves of your own.',
  tight: 'It works but some days get heavy. Tell the student in a few words.',
  doesnt_fit: 'Not everything fits before the test. Do not pretend it does: tell the student and give them two easy choices.',
  needs_override: 'This breaks a planning rule. The card still offers it with a "do it anyway" button: explain the warning in a few words and let the student decide. Do not refuse.',
  invalid: ''
}

const ERROR_TEXT: Record<string, string> = {
  in_past: 'That date is in the past.',
  no_study_day: 'That is a no-study day. Pick another day.',
  homework_fixed: 'Homework is fixed to its own day and cannot be moved.',
  category_not_allowed: 'next_day_prep is not allowed on vacation days (homework is).',
  invalid_rule: 'The condition of the rule is not valid.',
  after_exam_deadline: 'Exam prep must be strictly before the exam date.',
  exam_missing: 'exam_prep needs an existing exam (use an exam_id from get_exams). For a new exam use propose_exam_plan.',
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

/** Words that make it plausible the student wants something gone (EN + NL). */
const REMOVAL_WORDS = /\b(delet|remov|cancel|drop|scrap|get rid|take\b.{0,30}\b(out|off)|no longer|not happening|replace|swap|verwijder|weg|haal|geannuleerd|afgelast|gaat niet door|vervalt|schrap|niet meer|vervang)/i

class OpError extends Error {
  constructor(public code: string, message?: string) {
    super(message ?? ERROR_TEXT[code] ?? code)
  }
}

const need = <T>(v: T | undefined, name: string): T => {
  if (v === undefined) throw new OpError('missing_field', `Missing required field "${name}" for this op.`)
  return v
}

/** A ProposedChange without its summary, per op. */
type ChangeBody = ProposedChange extends infer C ? (C extends ProposedChange ? Omit<C, 'summary'> : never) : never

/** Maps one tool op (snake_case) to a ProposedChange body (without summary). add_exam_topics is expanded elsewhere. */
function toChangeBody(o: Op, snapshot: ScheduleSnapshot): ChangeBody {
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
      // Only spelled out when it is not the standard length; planChange fills in the same default otherwise.
      const estMinutes = o.est_minutes ?? (isRevisionName(topic) ? defaultNewItemMinutes(topic, date, snapshot) : undefined)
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
    case 'add_commitment':
      return { op: 'add_commitment', commitment: { name: text(need(o.name, 'name')), minutes: o.minutes ?? 60, weekday: o.weekday ?? null, date: o.weekday != null ? null : need(o.date, 'date') } }
    case 'delete_commitment':
      return { op: 'delete_commitment', commitmentId: need(o.commitment_id, 'commitment_id') }
    case 'rename_subject':
      return { op: 'rename_subject', from: text(need(o.from, 'from')), to: text(need(o.to, 'to')) }
    case 'set_constraints':
      return { op: 'set_constraints', constraints: need(o.constraints, 'constraints') }
    case 'set_rule': {
      const condition = need(o.condition, 'condition').trim()
      const valid = validateCondition(condition)
      if (!valid.ok) throw new OpError('invalid_rule', `The condition is not valid: ${valid.error}. Fix it and call propose_changes again.`)
      const remark = text(need(o.remark, 'remark'))
      if (!remark) throw new OpError('validation', 'remark must say the rule in a few words.')
      return { op: 'set_rule', action: need(o.action, 'action'), condition, remark }
    }
    case 'remove_rule': {
      const ruleId = need(o.rule_id, 'rule_id')
      if (!snapshot.rules?.some((r) => r.id === ruleId)) throw new OpError('not_found', `The student has no rule with id ${ruleId}. Use an id from "The student's own planning rules" in the context.`)
      return { op: 'remove_rule', ruleId }
    }
    case 'add_exam_topics':
      throw new OpError('validation', 'add_exam_topics must be expanded before conversion')
    case 'update_subjects':
      throw new OpError('validation', 'update_subjects is not a plan change')
  }
}

export const proposeChanges = defineTool({
  name: 'propose_changes',
  kind: 'propose',
  description:
    `Add a study item or propose edits to the plan. To add one item send a single op add_item (date, subject, category, topic; for exam_prep the exam is found by subject). Edits: add/edit/delete study items (move an item, change topic, notes, subject, category, exam link or status), edit/delete exams, add topics to an exam's scope (add_exam_topics, code assigns dates), set day type / max sessions for a day or date range (vacation, sick days, no-study day or trip = max_slots 0), add or remove an activity that makes a day lighter (add_commitment: swimming every Tuesday, a playdate on Friday), add or remove one of the student's own lasting planning rules (set_rule: "no Maths on Fridays"; remove_rule), change how much they study for good (set_constraints: study time per kind of day, revision length, one subject per day), rename a subject, update the student's subject list (update_subjects: add subjects, remove subjects or replace the whole list; must be the only op in the call, the student confirms it with Save). Up to ${MAX_CHANGES} ops. Send only what the student asked for: the engine works out every knock-on move itself and puts it on the card. Only give a date for an existing study item when the student named that day. If what the student asked for breaks a planning rule, propose it anyway: the card shows the warning and a "do it anyway" choice. Limits that hold for this request only ("not Saturday", "max an hour a day this time") go in params, together with the same changes. Nothing is saved: the student must press Apply. Use ids from get_schedule / get_exams. On error you get the failing op index and a reason.`,
  schema: z.object({
    changes: z.array(opSchema).min(1).max(MAX_CHANGES).describe('Ops in the order they should apply'),
    params: paramsSchema.optional().describe('Only when the student limits where things may go for this one request. Never saved; a lasting wish is set_rule.')
  }),
  run: ({ changes, params: rawParams }, { snapshot, profile, studentSaid }) => {
    const subjectOp = changes.findIndex((c) => c.op === 'update_subjects')
    if (subjectOp >= 0) {
      if (changes.length > 1) {
        return fail('subjects_must_be_alone', 'update_subjects must be the only op in the call. Nothing was proposed. Send the subject list change in its own propose_changes call, separately from the other changes.', { op_index: subjectOp })
      }
      return proposeSubjectList(changes[subjectOp]!, profile)
    }
    if (studentSaid !== undefined && !REMOVAL_WORDS.test(studentSaid)) {
      const idx = changes.findIndex((c) => c.op === 'delete_item' || c.op === 'delete_exam')
      if (idx >= 0) {
        return fail('delete_not_asked', 'The student did not ask to remove anything, so nothing can be deleted. Change what is there, or ask them in one short question what they want gone.', { op_index: idx })
      }
    }
    const locale = profile.locale
    const params = toProposeParams(rawParams)
    const hasParams = Object.keys(params).length > 0
    const proposed: ProposedChange[] = []
    const unplaced: Array<{ exam_id: number; topic: string }> = []
    const skipped: Array<{ exam_id: number; topic: string }> = []
    let working = snapshot
    let subjects: string[] | undefined = profile.subjects

    const reject = (opIndex: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
      fail(code, message, { op_index: opIndex, ...extra })

    const push = (body: ChangeBody, opIndex: number) => {
      const change = { ...body, summary: summarizeChange(body, working, locale) } as ProposedChange
      if (proposed.length >= MAX_CHANGES) return reject(opIndex, 'too_many_changes', ERROR_TEXT.too_many_changes!)
      let planned = planChange(change, working, { subjects })
      // A planning rule is no reason to refuse: the engine offers it with a warning. Everything else is.
      if (!planned.ok && isOverridable(planned.error)) planned = planChange(change, working, { subjects }, { override: true })
      if (!planned.ok) {
        return reject(opIndex, planned.error, ERROR_TEXT[planned.error] ?? planned.error, {
          failed_op: body.op,
          note: 'Nothing was proposed. Explain the reason to the student, or call again with a corrected list.'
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
            const date = findFirstFreeDate({ category: 'exam_prep', examId: exam.id, subject: exam.subject, topic }, withParamRules(working, params))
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
        note: 'There is no allowed day before the exam for these topics (or they already exist). Tell the student honestly.'
      })
    }

    // A move off a day that receives something new in this proposal is "making room": say so in plain words.
    const addDates = new Set(proposed.flatMap((c) => (c.op === 'add_item' ? [c.item.date] : [])))
    for (const c of proposed) {
      if (c.op !== 'update_item' || !c.patch.scheduledDate) continue
      const orig = snapshot.items.find((i) => i.id === c.itemId)
      if (orig && addDates.has(orig.scheduledDate) && orig.scheduledDate !== c.patch.scheduledDate) {
        c.summary = summarizeMoveForRoom(orig.topicOrSection, c.patch.scheduledDate, locale)
      }
    }

    // What the card will show. Only the requested changes are proposed: /api/agenda/propose works out the rest again.
    const engine = propose(proposed, snapshot, params, { subjects: profile.subjects, locale })
    if (engine.assessment.status === 'invalid') {
      const code = engine.assessment.error ?? 'validation'
      return reject(Math.min(engine.assessment.index ?? 0, changes.length - 1), code, ERROR_TEXT[code] ?? code)
    }
    const startsAsAsked = (o: AgendaOption) => proposed.every((c, n) => o.changes[n] === c)
    const asAsked = engine.options.find(startsAsAsked) ?? engine.options[0]!
    const knockOn = (o: AgendaOption) => (startsAsAsked(o) ? o.changes.slice(proposed.length) : o.changes).map((c) => c.summary)
    const applied = planChanges(asAsked.changes, snapshot, { subjects: profile.subjects, override: new Set(asAsked.overrideIndexes), maxChanges: MAX_SCHEDULE_CHANGES })
    const after = applied.ok ? applied.snapshot : working
    const pinned = new Set(snapshot.items.filter((i) => i.pinned).map((i) => i.id))
    const impact = dayImpact(touchedDates(snapshot, after), snapshot, after).map((d) => ({ ...d, movableItems: d.movableItems.filter((m) => !pinned.has(m.id)) }))
    const { status } = engine.assessment
    const warnings = asAsked.warnings.map(warningForModel)
    const breaksRule = asAsked.needsOverride
    const fullDays = status === 'tight' ? newlyFullDays(snapshot, after) : []
    const agendaCheck = {
      status: breaksRule ? 'needs_override' : status,
      ...(fullDays.length ? { days_that_get_too_full: fullDays } : {}),
      ...(knockOn(asAsked).length ? { also_changes: knockOn(asAsked) } : {}),
      ...(warnings.length ? { warnings } : {}),
      next: breaksRule ? NEXT.needs_override : NEXT[status]
    }
    const options = engine.options.map((o) => ({
      id: o.id,
      recommended: o.recommended,
      needs_override: o.needsOverride,
      ...(startsAsAsked(o) ? {} : { instead: true }),
      ...(knockOn(o).length ? { changes: knockOn(o) } : {}),
      ...(o.warnings.length ? { warnings: o.warnings.map(warningForModel) } : {})
    }))

    // One new item and nothing else on the card: the student gets the one-item confirm card (which cannot carry notes, params or warnings).
    const only = changes.length === 1 ? changes[0]! : undefined
    const added = proposed[0]
    const plain = !hasParams && !breaksRule && knockOn(asAsked).length === 0
    if (only?.op === 'add_item' && !only.notes && plain && added?.op === 'add_item') {
      const { date, category, topicOrSection, examId } = added.item
      const subject = text(only.subject!)
      const advice = impactAdvice(impact)
      return {
        result: {
          ok: true,
          item: { date, subject, category, topic: topicOrSection, exam_id: examId },
          impact: impact.map(impactForModel),
          agenda_check: agendaCheck,
          ...(advice
            ? {
                advice: `${advice} (A lone add_item moves nothing: to make room call propose_changes again with this add_item plus the update_item moves in one call, or ask.)`,
                lighter_days: lighterDays(after, examById(examId, snapshot.exams)?.examDate ?? addDays(snapshot.today, 14))
              }
            : {}),
          note: 'Allowed. Not saved: the student must confirm.'
        },
        proposal: { intent: 'add_item', proposedItem: { date, subject, category, topicOrSection, examId, estMinutes: after.items.at(-1)!.estMinutes } }
      }
    }

    return {
      result: {
        ok: true,
        count: proposed.length,
        changes: proposed.map((c) => ({ op: c.op, summary: c.summary })),
        impact: impact.map(impactForModel),
        agenda_check: agendaCheck,
        options,
        ...(unplaced.length ? { unplaced_topics: unplaced, unplaced_note: 'No allowed day before the exam for these topics. Tell the student.' } : {}),
        ...(skipped.length ? { already_in_scope: skipped } : {}),
        note: breaksRule
          ? 'Shown to the student with a warning. NOT applied. Say in a few words what the warning is and that they can still do it anyway (or take the other option, if there is one).'
          : 'Shown to the student as a card to review. NOT applied until they press Apply or tell you to go ahead.'
      },
      proposal: { intent: 'edit_plan', proposedChanges: proposed, ...(hasParams ? { proposeParams: params } : {}) }
    }
  }
})
