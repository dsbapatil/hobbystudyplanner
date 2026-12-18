import { isNoStudyDay } from './rules'
import { z } from 'zod'
import type { IsoDate, ScheduleSnapshot, SyllabusDraft } from '../types/planner'
import { dateRange, weekday } from './dates'
import { addRevisionToDraft, assignTopics, findRevisionDay } from './exam-plan'
import { effectiveDayType } from './rules'
import { listPlacementDays } from './slots'
import { clampTopicMinutes, dayBudgetMinutes, DEFAULT_ITEM_MINUTES } from './workload'

// AI-assisted exam planning. Gemini proposes minutes + dates from a compact context; this file builds that
// context and VALIDATES the answer. Anything missing or invalid is repaired by the deterministic
// workload-aware algorithm (assignTopics). Pure: the model is injected.

const DRAFT_EXAM_ID = -1
const MAX_CONTEXT_DAYS = 60
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export interface PlanTopic {
  name: string
  /** Minutes set by the student; always wins over the AI estimate. */
  estMinutes?: number
}

export interface PlanInput {
  subject: string
  title: string
  examDate: IsoDate
  topics: PlanTopic[]
}

export interface PlanContext {
  today: IsoDate
  exam: { subject: string; title: string; date: IsoDate }
  days: Array<{
    date: IsoDate
    weekday: string
    dayType: string
    budgetMinutes: number
    loadMinutes: number
    /** Rest day (budget 0): avoid. */
    rest: boolean
    /** Holds another exam's revision session: avoid. */
    revisionDay: boolean
    /** false = topics cannot go here (past, exam day or later, vacation rules); context only. */
    available: boolean
    items: Array<{ subject: string; category: string; estMinutes: number; status: string }>
  }>
  otherExams: Array<{ subject: string; date: IsoDate }>
  topics: Array<{ index: number; name: string; studentMinutes?: number }>
}

export type PlanSource = 'ai' | 'mixed' | 'fallback'

export interface PlanResult {
  draft: SyllabusDraft
  summary: string | null
  source: PlanSource
  /** Topics the model did not place validly (filled by the deterministic planner). */
  repairedCount: number
}

function withDraftExam(input: PlanInput, snapshot: ScheduleSnapshot): ScheduleSnapshot {
  return {
    ...snapshot,
    exams: [...snapshot.exams, { id: DRAFT_EXAM_ID, subject: input.subject, title: input.title, examDate: input.examDate, color: '' }]
  }
}

/** Compact context for the model: eligible days with their existing workload, other exams and the topics. */
export function buildPlanContext(input: PlanInput, snapshot: ScheduleSnapshot): PlanContext {
  const draft = withDraftExam(input, snapshot)
  const allowed = new Map(listPlacementDays({ category: 'exam_prep', examId: DRAFT_EXAM_ID }, draft).map((d) => [d.date, d]))
  // Every date from today to the exam day (inclusive, for context); only `available` days may receive topics.
  const dates = dateRange(snapshot.today, input.examDate).slice(0, MAX_CONTEXT_DAYS)
  return {
    today: snapshot.today,
    exam: { subject: input.subject, title: input.title, date: input.examDate },
    days: dates.map((date) => {
      const onDay = snapshot.items.filter((i) => i.scheduledDate === date && i.status !== 'spillover')
      return {
        date,
        weekday: WEEKDAYS[weekday(date)]!,
        dayType: effectiveDayType(date, snapshot.overrides),
        budgetMinutes: dayBudgetMinutes(date, draft),
        // Finished work no longer needs time.
        loadMinutes: onDay.filter((i) => i.status === 'pending').reduce((s, i) => s + (i.estMinutes ?? DEFAULT_ITEM_MINUTES), 0),
        rest: allowed.get(date)?.rest ?? isNoStudyDay(date, draft),
        revisionDay: !!allowed.get(date)?.revisionDay,
        available: allowed.has(date),
        items: onDay.map((i) => ({ subject: i.subject, category: i.category, estMinutes: i.estMinutes ?? DEFAULT_ITEM_MINUTES, status: i.status }))
      }
    }),
    otherExams: snapshot.exams
      .filter((e) => e.examDate >= snapshot.today)
      .map((e) => ({ subject: e.subject, date: e.examDate })),
    topics: input.topics.map((t, index) => ({
      index,
      name: t.name,
      ...(t.estMinutes != null ? { studentMinutes: clampTopicMinutes(t.estMinutes) } : {})
    }))
  }
}

// ---------- Model output ----------

const aiPlanSchema = z.object({
  items: z.array(z.object({ index: z.number(), estMinutes: z.number().optional(), date: z.string() })).default([]),
  summary: z.string().optional()
})

export interface AiPlan {
  items: Array<{ index: number; estMinutes?: number; date: string }>
  summary: string | null
}

/** Parses the model's JSON text (tolerates ``` fences). Null when it is not usable. */
export function parseAiPlan(text: string | null | undefined): AiPlan | null {
  if (!text) return null
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  let raw: unknown
  try {
    raw = JSON.parse(stripped)
  } catch {
    return null
  }
  const r = aiPlanSchema.safeParse(raw)
  if (!r.success) return null
  const summary = r.data.summary?.trim().slice(0, 400)
  return { items: r.data.items, summary: summary ? summary : null }
}

/** Simple estimate when the model gives none: 45 min, +15 for long topic names (capped at 60). */
export function heuristicMinutes(name: string): number {
  const words = name.trim().split(/\s+/).filter(Boolean).length
  return clampTopicMinutes(Math.min(60, 45 + (words > 6 ? 15 : 0)))
}

// ---------- Validation + repair ----------

/**
 * The model's minutes are used as they are; its dates are suggestions for the normal topic placement
 * (`assignTopics`), so a proposed date is kept exactly when no other day ranks better for that topic.
 * `ai = null` means the model failed: full fallback.
 */
export function validateAiPlan(ai: AiPlan | null, input: PlanInput, snapshot: ScheduleSnapshot, locale: string = 'en'): PlanResult {
  const n = input.topics.length
  const proposed = new Map<number, { date: string; estMinutes?: number }>()
  for (const it of ai?.items ?? []) {
    if (!Number.isInteger(it.index) || it.index < 0 || it.index >= n || proposed.has(it.index)) continue
    proposed.set(it.index, it)
  }

  const allowed = new Set(listPlacementDays({ category: 'exam_prep', examId: DRAFT_EXAM_ID }, withDraftExam(input, snapshot)).filter((d) => !d.rest).map((d) => d.date))
  const planned = assignTopics(
    input.topics.map((t, i) => {
      const p = proposed.get(i)
      return {
        name: t.name,
        estMinutes: t.estMinutes ?? p?.estMinutes ?? heuristicMinutes(t.name),
        suggested: p && /^\d{4}-\d{2}-\d{2}$/.test(p.date) ? (p.date as IsoDate) : null
      }
    }),
    input,
    snapshot,
    // The revision day stays free of topics while any other day has room.
    { reserveDate: findRevisionDay(input, snapshot) }
  )
  const kept = planned.assigned.filter((a, i) => a.date && a.date === proposed.get(i)?.date).length

  const items = planned.assigned.map((a) => ({ topicOrSection: a.name, scheduledDate: a.date, estMinutes: a.est }))
  items.sort((a, b) => (a.scheduledDate ?? '9999').localeCompare(b.scheduledDate ?? '9999'))

  // `fallback` = the model gave nothing usable. A usable answer whose dates were beaten by better days is `mixed`.
  const usable = [...proposed.values()].filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && allowed.has(p.date as IsoDate)).length
  const source: PlanSource = usable === 0 ? 'fallback' : kept === n ? 'ai' : 'mixed'
  return {
    draft: addRevisionToDraft({ subject: input.subject, title: input.title, examDate: input.examDate, items, dayLoads: planned.dayLoads, ...(planned.regrouped.length ? { displaced: planned.regrouped } : {}) }, snapshot, locale),
    // The model's summary describes its own dates.
    summary: source === 'ai' ? (ai?.summary ?? null) : null,
    source,
    repairedCount: n - kept
  }
}

/** Calls the model (injected) and validates. Never throws: any model failure becomes the fallback plan. */
export async function planExam(
  input: PlanInput,
  snapshot: ScheduleSnapshot,
  callModel: (ctx: PlanContext) => Promise<string>,
  locale: string = 'en'
): Promise<PlanResult> {
  let ai: AiPlan | null = null
  try {
    ai = parseAiPlan(await callModel(buildPlanContext(input, snapshot)))
  } catch {
    ai = null
  }
  return validateAiPlan(ai, input, snapshot, locale)
}
