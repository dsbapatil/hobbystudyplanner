import { z } from 'zod'
import type { IsoDate, ScheduleSnapshot, StudyItem, SyllabusDraft } from '../types/planner'
import { dateRange, weekday } from './dates'
import { addRevisionToDraft, assignTopics, findRevisionDay } from './exam-plan'
import { checkPlacement, effectiveDayType } from './rules'
import { listPlacementDays } from './slots'
import { clampTopicMinutes, dayBudgetMinutes, dayLoadMinutes, DEFAULT_ITEM_MINUTES } from './workload'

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
        rest: allowed.get(date)?.rest ?? dayBudgetMinutes(date, draft) === 0,
        revisionDay: allowed.get(date)?.revisionDay ?? false,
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
 * Accepts the AI's dates/minutes where they obey the rules (checkPlacement with the draft exam; busy days are fine),
 * and places every other topic with the workload-aware fallback, counting the accepted placements as load.
 * `ai = null` means the model failed: full fallback.
 */
export function validateAiPlan(ai: AiPlan | null, input: PlanInput, snapshot: ScheduleSnapshot, locale: string = 'en'): PlanResult {
  const n = input.topics.length
  const draftSnap = withDraftExam(input, snapshot)
  const accepted = new Map<number, { date: IsoDate; est: number }>()
  const seen = new Set<number>()
  // The revision day stays free of topics while any other day has room.
  const revisionDay = findRevisionDay(input, snapshot)
  const allowedDays = listPlacementDays({ category: 'exam_prep', examId: DRAFT_EXAM_ID }, draftSnap)
  const otherFree = allowedDays.some((d) => d.date !== revisionDay)
  const restDates = new Set(allowedDays.filter((d) => d.rest).map((d) => d.date))
  const revisionDates = new Set(allowedDays.filter((d) => d.revisionDay).map((d) => d.date))
  const goodDayExists = allowedDays.some((d) => !d.rest && !d.revisionDay && d.date !== revisionDay)

  for (const it of ai?.items ?? []) {
    if (!Number.isInteger(it.index) || it.index < 0 || it.index >= n) continue
    if (seen.has(it.index)) continue
    seen.add(it.index)
    const topic = input.topics[it.index]!
    const est = clampTopicMinutes(topic.estMinutes ?? it.estMinutes ?? heuristicMinutes(topic.name))
    if (!/^\d{4}-\d{2}-\d{2}$/.test(it.date)) continue
    const date = it.date as IsoDate
    if (date === revisionDay && otherFree) continue
    if (!checkPlacement({ category: 'exam_prep', examId: DRAFT_EXAM_ID }, date, draftSnap).ok) continue
    // A rest day or another subject's revision day is replaced when any better day exists.
    if ((restDates.has(date) || revisionDates.has(date)) && goodDayExists) continue
    accepted.set(it.index, { date, est })
  }

  // Repair: the rest go through the deterministic planner with the accepted placements counted as existing load.
  const restIdx = input.topics.map((_, i) => i).filter((i) => !accepted.has(i))
  const synthetic: StudyItem[] = [...accepted.entries()].map(([i, a], k) => ({
    id: -(k + 1),
    scheduledDate: a.date,
    subject: input.subject,
    category: 'exam_prep',
    topicOrSection: input.topics[i]!.name,
    status: 'pending',
    examId: DRAFT_EXAM_ID,
    notes: '',
    estMinutes: a.est
  }))
  const repaired = assignTopics(
    restIdx.map((i) => ({ name: input.topics[i]!.name, estMinutes: input.topics[i]!.estMinutes ?? heuristicMinutes(input.topics[i]!.name) })),
    input,
    { ...snapshot, items: [...snapshot.items, ...synthetic] },
    { reserveDate: revisionDay }
  )
  const byIndex = new Map(restIdx.map((i, k) => [i, repaired.assigned[k]!]))

  const items = input.topics.map((t, i) => {
    const a = accepted.get(i)
    if (a) return { topicOrSection: t.name, scheduledDate: a.date as IsoDate | null, estMinutes: a.est }
    const r = byIndex.get(i)!
    return { topicOrSection: t.name, scheduledDate: r.date, estMinutes: r.est }
  })

  const dayLoads: Record<IsoDate, number> = {}
  for (const it of items) {
    if (!it.scheduledDate) continue
    dayLoads[it.scheduledDate] = (dayLoads[it.scheduledDate] ?? dayLoadMinutes(it.scheduledDate, snapshot)) + it.estMinutes
  }
  items.sort((a, b) => (a.scheduledDate ?? '9999').localeCompare(b.scheduledDate ?? '9999'))

  const source: PlanSource = !ai || accepted.size === 0 ? 'fallback' : accepted.size === n ? 'ai' : 'mixed'
  return {
    draft: addRevisionToDraft({ subject: input.subject, title: input.title, examDate: input.examDate, items, dayLoads }, snapshot, locale),
    summary: source === 'fallback' ? null : (ai?.summary ?? null),
    source,
    repairedCount: n - accepted.size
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
