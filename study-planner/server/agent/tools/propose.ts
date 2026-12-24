import { z } from 'zod'
import type { ProposedChange, ScheduleSnapshot, StudentProfile } from '../../../shared/types/planner'
import type { ToolOutcome } from '../types'
import { WEEKDAY_KEYS } from '../../../shared/types/planner'
import { MAX_CHANGES, planChange, planChanges } from '../../../shared/utils/changes'
import { newlyFullDays } from '../../../shared/utils/agenda'
import { validateCondition } from '../../../shared/utils/agenda-rules'
import { MAX_SCHEDULE_CHANGES, propose, type AgendaOption, type AgendaWarning, type ProposeParams, type ProposeResult } from '../../../shared/utils/engine'
import { summarizeChange, summarizeMoveForRoom } from '../../../shared/utils/change-summary'
import { constraintsSchema } from '../../../shared/utils/changes-schema'
import { dayImpact, impactAdvice, lighterDays, touchedDates, type DayImpact } from '../../../shared/utils/day-impact'
import { addDays } from '../../../shared/utils/dates'
import { defaultNewItemMinutes } from '../../../shared/utils/exam-plan'
import { examById } from '../../../shared/utils/rules'
import { findFirstFreeDate } from '../../../shared/utils/slots'
import { defineTool, fail, isoDateArg } from './define'

const MAX_TOPICS = 30

const text = (s: string) => s.trim().replace(/\s+/g, ' ')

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

// ---------- propose: edit / delete / rename / reschedule / notes / day settings ----------

const CHANGE_OPS = ['add_item', 'update_item', 'delete_item', 'add_exam', 'update_exam', 'set_exam_scope', 'delete_exam', 'set_day', 'rename_subject', 'add_exam_topics', 'add_commitment', 'delete_commitment', 'set_constraints', 'set_rule', 'remove_rule', 'update_subjects'] as const

// One flat object per op (instead of a discriminated union): simpler, more robust function declarations for Gemini.
const opSchema = z.object({
  op: z.enum(CHANGE_OPS),
  item_id: z.number().int().optional().describe('update_item / delete_item: id of the item (from get_agenda or get_exams)'),
  exam_id: z.number().int().optional().describe('add_item (exam_prep), update_item (link to this exam), update_exam, delete_exam, add_exam_topics: exam id (from get_exams)'),
  clear_exam: z.boolean().optional().describe('update_item: true to unlink the item from its exam (only for homework / vocab)'),
  date: isoDateArg.optional().describe('add_item: the day. update_item: the NEW day (homework moves only inside its window)'),
  topic: z.string().min(1).max(120).optional().describe('add_item: topic. update_item: the new topic text'),
  subject: z.string().min(1).max(60).optional().describe('add_item / update_item / add_exam / update_exam: subject'),
  kind: z.enum(['homework', 'vocab', 'exam_prep', 'revision']).optional().describe('add_item / update_item: task kind'),
  language: z.string().min(1).max(60).optional().describe('add_item / update_item (vocab): language name'),
  notes: z.string().max(4000).optional().describe('add_item: a note for the task. update_item: plain text to ADD at the end of its note. What is already there always stays; you cannot rewrite or remove it'),
  status: z.enum(['pending', 'done']).optional().describe('update_item: new status'),
  title: z.string().min(1).max(120).optional().describe('add_exam / update_exam: exam title, e.g. "Chapter 4 test"'),
  exam_date: isoDateArg.optional().describe('add_exam (after today) / update_exam: exam date'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('update_exam: color like #3b82f6'),
  topics: z.array(z.string().min(1).max(120)).max(MAX_TOPICS).optional().describe('add_exam / add_exam_topics: ordered study topics (about 40 min each); code assigns the dates and adds the revision day'),
  start_date: isoDateArg.optional().describe('set_day: first day'),
  end_date: isoDateArg.optional().describe('set_day: last day (default: start_date)'),
  day_type: z.enum(['school', 'weekend', 'vacation', 'rest']).optional().describe('set_day: new day type (rest = no studying)'),
  session: z.enum(['normal', 'extended', 'max']).optional().describe('set_day: study session length'),
  from: z.string().min(1).max(60).optional().describe('rename_subject: current subject name'),
  to: z.string().min(1).max(60).optional().describe('rename_subject: new subject name'),
  name: z.string().min(1).max(60).optional().describe('add_commitment: what it is, e.g. "Swimming"'),
  minutes: z.number().int().min(15).max(720).optional().describe('add_commitment: how much study time it takes away that day (include travel; default 60)'),
  weekday: z.number().int().min(0).max(6).optional().describe('add_commitment: weekly activity, 0 = Sunday, 1 = Monday ... 6 = Saturday. For a one-off use date instead'),
  commitment_id: z.number().int().optional().describe('delete_commitment: id from the "Activities" list in the context'),
  add: z.array(z.string().min(1).max(60)).max(20).optional().describe('update_subjects: subjects to add to the current list'),
  remove: z.array(z.string().min(1).max(60)).max(20).optional().describe('update_subjects: subjects to remove from the current list'),
  replace_all: z.array(z.string().min(1).max(60)).min(1).max(30).optional().describe('update_subjects: replace the whole subject list with these subjects'),
  constraints: constraintsSchema.optional().describe('set_constraints: only the student settings that change. Minute fields (10..240): schoolSessionMinutes, weekendSessionMinutes, extendedSessionMinutes, revisionDayMinutes, maxSessionMinutes, homeworkMinutes, vocabMinutes, topicMinutes, revisionMinutes. oneSubjectPerDay: boolean.'),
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

function toProposeParams(p: z.infer<typeof paramsSchema> | undefined, direct?: boolean): ProposeParams {
  return {
    ...(p?.exclude_dates?.length ? { excludeDates: p.exclude_dates } : {}),
    ...(p?.exclude_weekdays?.length ? { excludeWeekdays: p.exclude_weekdays } : {}),
    ...(p?.max_minutes_per_day != null ? { maxMinutesPerDay: p.max_minutes_per_day } : {}),
    ...(direct ? { direct: true } : {})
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
  homework_window: 'homework can only be done between its school day and the day before the next school day',
  revision_day_only: 'revision stays on the day before the test',
  task_too_long: 'a single task cannot be longer than 240 minutes',
  after_exam_deadline: 'that is on or after the test',
  no_study_day: 'that is a rest day without studying',
  student_rule: "that breaks one of the student's own rules",
  doesnt_fit: 'not everything fits before the test',
  day_too_full: 'a day gets very full',
  uses_extended: 'a school day is extended to 170 minutes',
  uses_max: 'a day uses the maximum 240-minute session'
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
  blocked: 'This cannot be placed as requested. Explain why in plain words and ask what they prefer.',
  invalid: ''
}

const ERROR_TEXT: Record<string, string> = {
  in_past: 'That date is in the past.',
  no_study_day: 'That is a rest day without studying. Pick another day.',
  homework_window: 'Homework can only be placed between its school day and the day before the next school day.',
  rest_day_homework: 'There is unfinished homework on that day. Ask the student to finish it or remove it first; then it can become a rest day. Do not remove it yourself unless they ask.',
  revision_day_only: 'Revision must stay on the day before its exam.',
  task_too_long: 'A single task cannot exceed 240 minutes.',
  invalid_rule: 'The condition of the rule is not valid.',
  student_rule: "That breaks one of the student's own rules.",
  after_exam_deadline: 'Exam prep must be strictly before the exam date.',
  exam_missing: 'exam_prep needs an existing exam (use an exam_id from get_exams). For a new exam use op add_exam (subject, title, exam_date, ordered topics).',
  not_found: 'No item or exam with that id. Look it up with get_agenda or get_exams.',
  nothing_to_update: 'The change does not change anything.',
  exam_in_past: 'The exam date must be after today.',
  exam_no_room: 'There is not enough room before that exam for all the topics and the revision day. Ask the student which days they can study, or to drop a topic.',
  invalid_range: 'end_date is before start_date.',
  range_too_long: 'Date range is too long (max 366 days).',
  nothing_to_change: 'Old and new name are the same.',
  subject_not_found: 'No subject with that name was found.',
  too_many_changes: `At most ${MAX_CHANGES} changes per proposal. Split the request in parts.`,
  note_too_long: 'The note is full. Ask the student to make it shorter first.',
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
      const kind = need(o.kind, 'kind')
      let examId: number | null = null
      let subject = need(o.subject, 'subject')
      if (kind === 'exam_prep' || kind === 'revision') {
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
      const estMinutes = kind === 'revision' ? defaultNewItemMinutes(topic, date, snapshot) : undefined
      return { op: 'add_item', item: { date, subject: text(subject), kind, ...(o.language ? { language: text(o.language) } : {}), topicOrSection: topic, examId, ...(o.notes ? { notes: o.notes } : {}), ...(estMinutes != null ? { estMinutes } : {}) } }
    }
    case 'update_item': {
      const patch: Extract<ProposedChange, { op: 'update_item' }>['patch'] = {}
      if (o.topic !== undefined) patch.topicOrSection = text(o.topic)
      if (o.date !== undefined) patch.scheduledDate = o.date
      if (o.notes?.trim()) patch.addNote = o.notes.trim()
      if (o.subject !== undefined) patch.subject = text(o.subject)
      if (o.kind !== undefined) patch.kind = o.kind
      if (o.language !== undefined) patch.language = text(o.language)
      if (o.exam_id !== undefined) patch.examId = o.exam_id
      else if (o.clear_exam) patch.examId = null
      if (o.status !== undefined) patch.status = o.status
      return { op: 'update_item', itemId: need(o.item_id, 'item_id'), patch }
    }
    case 'delete_item':
      return { op: 'delete_item', itemId: need(o.item_id, 'item_id') }
    case 'add_exam': {
      const topics = need(o.topics, 'topics').map(text).filter(Boolean)
      return { op: 'add_exam', exam: { subject: text(need(o.subject, 'subject')), title: text(need(o.title, 'title')), examDate: need(o.exam_date, 'exam_date'), ...(o.color ? { color: o.color } : {}), topics } }
    }
    case 'update_exam': {
      const patch: Extract<ProposedChange, { op: 'update_exam' }>['patch'] = {}
      if (o.title !== undefined) patch.title = text(o.title)
      if (o.subject !== undefined) patch.subject = text(o.subject)
      if (o.exam_date !== undefined) patch.examDate = o.exam_date
      if (o.color !== undefined) patch.color = o.color
      return { op: 'update_exam', examId: need(o.exam_id, 'exam_id'), patch }
    }
    case 'set_exam_scope': {
      const topics = need(o.topics, 'topics').map(text).filter(Boolean)
      return { op: 'set_exam_scope', examId: need(o.exam_id, 'exam_id'), topics }
    }
    case 'delete_exam':
      return { op: 'delete_exam', examId: need(o.exam_id, 'exam_id') }
    case 'set_day': {
      const startDate = need(o.start_date, 'start_date')
      return { op: 'set_day', startDate, endDate: o.end_date ?? startDate, ...(o.day_type ? { dayType: o.day_type } : {}), ...(o.session ? { session: o.session } : {}), ...(o.remark ? { remark: text(o.remark) } : {}) }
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
      if (!valid.ok) throw new OpError('invalid_rule', `The condition is not valid: ${valid.error}. Fix it and call propose again.`)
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
  name: 'propose',
  kind: 'propose',
  description:
    `Propose any schedule change (add/edit/delete tasks, add/edit/delete exams (add_exam takes the ordered topics, code assigns the dates and the revision day), add exam topics, set day type/session/rest/vacation, add/remove commitments, set/remove planning rules, update settings, rename or update subjects). Up to ${MAX_CHANGES} ops. Send only what the student asked for: the engine computes all knock-on moves and session escalations and attaches the options card automatically. Pass direct: true only when the student insisted on placing something despite a soft rule ("put it on Saturday anyway"). Nothing is saved until the student confirms.`,
  schema: z.object({
    changes: z.array(opSchema).min(1).max(MAX_CHANGES).describe('Ops in the order they should apply'),
    params: paramsSchema.optional().describe('One-request limits ("not Saturday"). Never saved; a lasting wish is set_rule.'),
    direct: z.boolean().optional().describe('true only when the student insisted on a direct granular edit ignoring soft rules')
  }),
  run: ({ changes, params: rawParams, direct }, { snapshot, profile, studentSaid }) => {
    const subjectOp = changes.findIndex((c) => c.op === 'update_subjects')
    if (subjectOp >= 0) {
      if (changes.length > 1) {
        return fail('subjects_must_be_alone', 'update_subjects must be the only op in the call. Nothing was proposed. Send the subject list change in its own propose call, separately from the other changes.', { op_index: subjectOp })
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
    const params = toProposeParams(rawParams, direct)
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
      const planned = planChange(change, working, { subjects, locale })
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
            const date = findFirstFreeDate({ kind: 'exam_prep', examId: exam.id, subject: exam.subject, topic }, withParamRules(working, params))
            if (!date) {
              unplaced.push({ exam_id: exam.id, topic })
              continue
            }
            const err = push({ op: 'add_item', item: { date, subject: exam.subject, kind: 'exam_prep', topicOrSection: topic, examId: exam.id } }, idx)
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
    if (engine.status === 'BLOCKED' || engine.options.length === 0) {
      const code = engine.assessment.error ?? 'validation'
      return reject(Math.min(engine.assessment.index ?? 0, changes.length - 1), code, ERROR_TEXT[code] ?? code)
    }
    const startsAsAsked = (o: AgendaOption) => proposed.every((c, n) => o.changes[n] === c)
    const asAsked = engine.options.find(startsAsAsked) ?? engine.options[0]!
    const knockOn = (o: AgendaOption) => (startsAsAsked(o) ? o.changes.slice(proposed.length) : o.changes).map((c) => c.summary)
    const applied = planChanges(asAsked.changes, snapshot, { subjects: profile.subjects, locale, maxChanges: MAX_SCHEDULE_CHANGES })
    const after = applied.ok ? applied.snapshot : working
    const impact = dayImpact(touchedDates(snapshot, after), snapshot, after)
    const { status } = engine.assessment
    const warnings = asAsked.warnings.map(warningForModel)
    const fullDays = status === 'tight' ? newlyFullDays(snapshot, after) : []
    const agendaCheck = {
      status,
      ...(fullDays.length ? { days_that_get_too_full: fullDays } : {}),
      ...(knockOn(asAsked).length ? { also_changes: knockOn(asAsked) } : {}),
      ...(warnings.length ? { warnings } : {}),
      next: NEXT[status]
    }
    const options = engine.options.map((o) => ({
      id: o.id,
      recommended: o.recommended,
      ...(startsAsAsked(o) ? {} : { instead: true }),
      ...(knockOn(o).length ? { changes: knockOn(o) } : {}),
      ...(o.warnings.length ? { warnings: o.warnings.map(warningForModel) } : {})
    }))

    const only = changes.length === 1 ? changes[0]! : undefined
    const added = proposed[0]
    const plain = !hasParams && knockOn(asAsked).length === 0
    if (only?.op === 'add_item' && !only.notes && plain && added?.op === 'add_item') {
      const { date, kind, topicOrSection, examId, language } = added.item
      const subject = text(only.subject!)
      const advice = impactAdvice(impact)
      return {
        result: {
          ok: true,
          item: { date, subject, kind, topic: topicOrSection, exam_id: examId },
          impact: impact.map(impactForModel),
          agenda_check: agendaCheck,
          ...(advice
            ? {
                advice: `${advice} (A lone add_item moves nothing: to make room call propose again with this add_item plus the update_item moves in one call, or ask.)`,
                lighter_days: lighterDays(after, examById(examId, snapshot.exams)?.examDate ?? addDays(snapshot.today, 14))
              }
            : {}),
          note: 'Allowed. Not saved: the student must confirm.'
        },
        proposal: { intent: 'add_item', proposedItem: { date, subject, kind, language, topicOrSection, examId, estMinutes: after.items.at(-1)!.estMinutes } }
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
        note: 'Shown to the student as a card to review. NOT applied until they press Apply or tell you to go ahead.'
      },
      proposal: { intent: 'edit_plan', proposedChanges: proposed, ...(hasParams ? { proposeParams: params } : {}) }
    }
  }
})
