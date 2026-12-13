import type { DisplacedMove, DraftStudyItem, IsoDate, ScheduleSnapshot, StudyItem, SyllabusDraft } from '../types/planner'
import { addDays } from './dates'
import { checkPlacement } from './rules'
import { findFirstFreeDate, listPlacementDays, reserve } from './slots'
import { clampTopicMinutes, DEFAULT_ITEM_MINUTES, dayBudgetMinutes, dayLoadMinutes, isRevisionItem, isRevisionName } from './workload'

export { isRevisionName }

// Exam plan distribution (design-review C10): topics come from the student or the agent,
// dates are always assigned here so they respect the cap, day types and the exam deadline.

const DRAFT_EXAM_ID = -1

/** Turns free text ("one topic per line" or comma separated) into clean topic names. */
export function splitTopicsText(text: string): string[] {
  return text
    .split(/\r?\n|;/)
    .flatMap((line) => (line.includes(',') && !/\d,\d/.test(line) ? line.split(',') : [line]))
    .map((t) => t.replace(/^\s*(?:[-*•]\s*|\d+[.)]\s+)/, '').trim())
    .filter((t) => t.length > 0)
}

export type TopicInput = string | { name: string; estMinutes?: number }

/**
 * Workload-aware distribution. Topics are placed greedily, in order, on the eligible day (free slot, rules
 * respected) that minimises: (a) overload beyond the day's minute budget, (b) resulting load in minutes,
 * (c) distance to the topic's evenly spaced target position, (d) earlier date.
 * Topics with no eligible day get scheduledDate = null. Output is sorted by date (stable in topic order).
 */
export function distributeTopics(
  topicsIn: TopicInput[],
  exam: { subject: string; title: string; examDate: IsoDate },
  snapshot: ScheduleSnapshot,
  opts: AssignOptions = {}
): SyllabusDraft {
  const { assigned, dayLoads } = assignTopics(topicsIn, exam, snapshot, opts)
  const items = assigned.map((a) => ({ topicOrSection: a.name, scheduledDate: a.date, estMinutes: a.est }))
  // Keep the plan in date order (stable, so same-day topics keep their input order).
  items.sort((a, b) => (a.scheduledDate ?? '9999').localeCompare(b.scheduledDate ?? '9999'))
  return { subject: exam.subject, title: exam.title, examDate: exam.examDate, items, dayLoads }
}

/** Same algorithm as distributeTopics, but results stay in input order (used to merge with AI placements). */
export function assignTopics(
  topicsIn: TopicInput[],
  exam: { subject: string; title: string; examDate: IsoDate },
  snapshot: ScheduleSnapshot,
  opts: AssignOptions = {}
): { assigned: Array<{ name: string; est: number; date: IsoDate | null }>; dayLoads: Record<IsoDate, number> } {
  const topics = topicsIn.map((t) =>
    typeof t === 'string' ? { name: t, est: DEFAULT_ITEM_MINUTES } : { name: t.name, est: clampTopicMinutes(t.estMinutes ?? DEFAULT_ITEM_MINUTES) }
  )
  // Treat the not-yet-saved exam as a real one so the normal placement rules apply.
  const draftSnapshot: ScheduleSnapshot = {
    ...snapshot,
    exams: [...snapshot.exams, { id: DRAFT_EXAM_ID, subject: exam.subject, title: exam.title, examDate: exam.examDate, color: '' }]
  }
  // Every allowed day (no item cap): rest days and days holding a revision session are the last resort.
  const freeDays = listPlacementDays({ category: 'exam_prep', examId: DRAFT_EXAM_ID }, draftSnapshot)
  const revisionDay = new Map(freeDays.map((d) => [d.date, d.revisionDay]))
  const restDay = new Map(freeDays.map((d) => [d.date, d.rest]))
  const load = new Map(freeDays.map((d) => [d.date, dayLoadMinutes(d.date, draftSnapshot)]))
  const budget = new Map(freeDays.map((d) => [d.date, dayBudgetMinutes(d.date, draftSnapshot)]))
  const placedOn = new Set<IsoDate>()

  const assigned = topics.map((t, i) => {
    // Evenly spaced target position over the whole period (index into the eligible days).
    const target = ((i + 0.5) * freeDays.length) / topics.length - 0.5
    let best: { date: IsoDate; score: Score } | null = null
    freeDays.forEach((d, idx) => {
      const result = load.get(d.date)! + t.est
      const score: Score = [
        restDay.get(d.date) ? 1 : 0,
        // Revision day (this exam's or another's): only used when no other day is allowed.
        d.date === opts.reserveDate || revisionDay.get(d.date) ? 1 : 0,
        Math.max(0, result - budget.get(d.date)!),
        result,
        Math.abs(idx - target),
        d.date
      ]
      if (!best || compareScore(score, best.score) < 0) best = { date: d.date, score }
    })
    const chosen = (best as { date: IsoDate } | null)?.date ?? null
    if (chosen) {
      load.set(chosen, load.get(chosen)! + t.est)
      placedOn.add(chosen)
    }
    return { name: t.name, est: t.est, date: chosen }
  })

  const dayLoads: Record<IsoDate, number> = {}
  for (const d of placedOn) dayLoads[d] = load.get(d)!
  return { assigned, dayLoads }
}

type Score = [number, number, number, number, number, string]

function compareScore(a: Score, b: Score): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3] || a[4] - b[4] || a[5].localeCompare(b[5])
}

export interface AssignOptions {
  /** Day kept free of regular topics (the revision day); used only if nothing else has room. */
  reserveDate?: IsoDate | null
}

// ---------- Revision task (the day before the exam) ----------

export type PlanLocale = 'en' | 'nl'
export const REVISION_TITLES: Record<PlanLocale, string> = { en: 'Revise all topics', nl: 'Alles herhalen' }
export const REVISION_MINUTES = 120
const REVISION_MIN_MINUTES = 60

export function revisionTitle(locale: string): string {
  return REVISION_TITLES[locale === 'nl' ? 'nl' : 'en']
}

/** Length of a revision session on a date: about 2 hours, clamped to the day's budget, at least 60 minutes. */
export function revisionMinutes(date: IsoDate, snapshot: ScheduleSnapshot): number {
  return Math.max(REVISION_MIN_MINUTES, Math.min(REVISION_MINUTES, dayBudgetMinutes(date, snapshot)))
}

/** Default estimate for a newly added item: revision-like names get a long session, everything else 40 minutes. */
export function defaultNewItemMinutes(topic: string, date: IsoDate, snapshot: ScheduleSnapshot): number {
  return isRevisionName(topic) ? revisionMinutes(date, snapshot) : DEFAULT_ITEM_MINUTES
}

type ExamLike = { subject: string; title: string; examDate: IsoDate }

function planSnapshot(exam: ExamLike, snapshot: ScheduleSnapshot, items: DraftStudyItem[]): ScheduleSnapshot {
  const synthetic: StudyItem[] = items
    .filter((i) => i.scheduledDate)
    .map((i, k) => ({
      id: -(k + 1000),
      scheduledDate: i.scheduledDate!,
      subject: exam.subject,
      category: 'exam_prep' as const,
      topicOrSection: i.topicOrSection,
      status: 'pending' as const,
      examId: DRAFT_EXAM_ID,
      notes: '',
      estMinutes: i.estMinutes ?? DEFAULT_ITEM_MINUTES
    }))
  return {
    ...snapshot,
    items: [...snapshot.items, ...synthetic],
    exams: [...snapshot.exams, { id: DRAFT_EXAM_ID, subject: exam.subject, title: exam.title, examDate: exam.examDate, color: '' }]
  }
}

/**
 * The day for the revision session: the day before the exam, else the latest earlier day that is allowed.
 * A day that already holds another revision is skipped when an alternative exists (the earlier exam's revision goes a day earlier).
 */
export function findRevisionDay(exam: ExamLike, snapshot: ScheduleSnapshot, items: DraftStudyItem[] = []): IsoDate | null {
  const snap = planSnapshot(exam, snapshot, items)
  let fallback: IsoDate | null = null
  for (let d = addDays(exam.examDate, -1); d >= snapshot.today; d = addDays(d, -1)) {
    if (!checkPlacement({ category: 'exam_prep', examId: DRAFT_EXAM_ID }, d, snap).ok) continue
    if (!snap.items.some((i) => i.scheduledDate === d && isRevisionItem(i))) return d
    fallback ??= d
  }
  return fallback
}

/** Adds exactly one revision item (see findRevisionDay) unless the plan already has a revision-like topic. Result sorted by date. */
export function addRevisionTask(items: DraftStudyItem[], exam: ExamLike, snapshot: ScheduleSnapshot, locale: string): DraftStudyItem[] {
  if (items.some((i) => isRevisionName(i.topicOrSection))) return items
  const date = findRevisionDay(exam, snapshot, items)
  if (!date) return items
  const est = revisionMinutes(date, snapshot)
  const out = [...items, { topicOrSection: revisionTitle(locale), scheduledDate: date, estMinutes: est }]
  return out.sort((a, b) => (a.scheduledDate ?? '9999').localeCompare(b.scheduledDate ?? '9999'))
}

/**
 * A revision day belongs to that one subject: other pending exam prep already on `date` moves to lighter days
 * before its own exam. `items` is the draft plan including the revision item. Items with nowhere else to go stay.
 */
export function displacedByRevision(date: IsoDate, exam: ExamLike, items: DraftStudyItem[], snapshot: ScheduleSnapshot): DisplacedMove[] {
  const snap = planSnapshot(exam, snapshot, items)
  const reserved = new Map<IsoDate, number>()
  const movers = snapshot.items
    .filter((i) => i.scheduledDate === date && i.category === 'exam_prep' && i.status === 'pending' && !isRevisionName(i.topicOrSection))
    .sort((a, b) => a.id - b.id)
  const out: DisplacedMove[] = []
  for (const m of movers) {
    const to = findFirstFreeDate({ category: 'exam_prep', examId: m.examId, itemId: m.id }, snap, { from: snapshot.today, reserved })
    if (!to || to === date) continue
    reserve(reserved, to)
    out.push({ itemId: m.id, subject: m.subject, topic: m.topicOrSection, fromDate: date, toDate: to })
  }
  return out
}

/** addRevisionTask for a whole draft, keeping dayLoads in step and listing the prep it pushes off the revision day. */
export function addRevisionToDraft(draft: SyllabusDraft, snapshot: ScheduleSnapshot, locale: string): SyllabusDraft {
  const items = addRevisionTask(draft.items, draft, snapshot, locale)
  if (items === draft.items) return draft
  const dayLoads = { ...(draft.dayLoads ?? {}) }
  const added = items.find((i) => !draft.items.includes(i))
  if (added?.scheduledDate) {
    dayLoads[added.scheduledDate] = (dayLoads[added.scheduledDate] ?? dayLoadMinutes(added.scheduledDate, snapshot)) + (added.estMinutes ?? 0)
  }
  const displaced = added?.scheduledDate ? displacedByRevision(added.scheduledDate, draft, items, snapshot) : []
  for (const d of displaced) {
    const est = snapshot.items.find((i) => i.id === d.itemId)?.estMinutes ?? DEFAULT_ITEM_MINUTES
    dayLoads[d.fromDate] = Math.max(0, (dayLoads[d.fromDate] ?? 0) - est)
    dayLoads[d.toDate] = (dayLoads[d.toDate] ?? dayLoadMinutes(d.toDate, snapshot)) + est
  }
  return { ...draft, items, dayLoads, ...(displaced.length ? { displaced } : {}) }
}

/** Full exam plan without the AI: topics (revision day reserved) plus the revision task. */
export function planWithRevision(topics: TopicInput[], exam: ExamLike, snapshot: ScheduleSnapshot, locale: string): SyllabusDraft {
  const reserveDate = findRevisionDay(exam, snapshot)
  return addRevisionToDraft(distributeTopics(topics, exam, snapshot, { reserveDate }), snapshot, locale)
}
