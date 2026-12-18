import type { DisplacedMove, DraftStudyItem, IsoDate, ScheduleSnapshot, StudyItem, SyllabusDraft } from '../types/planner'
import { compareKeys, TOPICS_PER_SESSION } from './day-score'
import { addDays } from './dates'
import { checkPlacement, isNoStudyDay } from './rules'
import { findFirstFreeDate, listPlacementDays } from './slots'
import { clampTopicMinutes, DEFAULT_ITEM_MINUTES, dayBudgetMinutes, dayLoadMinutes, isLanguageSubject, isRevisionName, isVocabItem, isVocabName, isVocabPracticeName, VOCAB_TITLES, oneSubjectPerDay, resolveSettings, taskType, VOCAB_MINUTES } from './workload'

// Exam plan distribution (design-review C10): topics come from the student or the agent,
// dates are always assigned here so they respect the cap, day types and the exam deadline.

/** Placeholder id of the exam being planned. Far below -1, -2, ...: those are exams added earlier in the same request. */
export const DRAFT_EXAM_ID = -1_000_000

export type TopicInput = string | { name: string; estMinutes?: number; /** A date proposed elsewhere (Gemini): used when it is as good as the best day. */ suggested?: IsoDate | null }

/**
 * Workload-aware distribution. Topics are placed one by one, in order, on a day that ranks best for them (`dayKey` in
 * day-score.ts, counting the topics already placed). Among equally good days: the topic's suggested date, then the
 * lightest day, then the day nearest its evenly spaced position. Topics with no allowed day get scheduledDate = null.
 * Output is sorted by date (stable in topic order).
 */
export function distributeTopics(
  topicsIn: TopicInput[],
  exam: { subject: string; title: string; examDate: IsoDate },
  snapshot: ScheduleSnapshot,
  opts: AssignOptions = {}
): SyllabusDraft {
  const { assigned, dayLoads, regrouped } = assignTopics(topicsIn, exam, snapshot, opts)
  const items = assigned.map((a) => ({ topicOrSection: a.name, scheduledDate: a.date, estMinutes: a.est }))
  // Keep the plan in date order (stable, so same-day topics keep their input order).
  items.sort((a, b) => (a.scheduledDate ?? '9999').localeCompare(b.scheduledDate ?? '9999'))
  return { subject: exam.subject, title: exam.title, examDate: exam.examDate, items, dayLoads, ...(regrouped.length ? { displaced: regrouped } : {}) }
}

type Topic = { name: string; est: number; suggested: IsoDate | null }
type Assigned = { name: string; est: number; date: IsoDate | null }

/** Longest session of one subject on one day when its topics are split up. */
const SESSION_MAX_MINUTES = 120

/** Topic indexes grouped, in topic order, into sessions of at most 2 topics and 120 minutes. */
function sessionsOf(topics: Topic[]): number[][] {
  const out: number[][] = []
  let minutes = 0
  topics.forEach((t, i) => {
    if (taskType(t.name) !== 'topic') return
    const last = out.at(-1)
    if (last && last.length < TOPICS_PER_SESSION && minutes + t.est <= SESSION_MAX_MINUTES) {
      last.push(i)
      minutes += t.est
    } else {
      out.push([i])
      minutes = t.est
    }
  })
  return out
}

/**
 * A day for each session, spread evenly between today and the test. Sessions for which no day has room for all
 * their topics are left out; those topics are then placed one by one.
 */
function placeSessions(topics: Topic[], exam: ExamLike, snapshot: ScheduleSnapshot, opts: AssignOptions): Map<number, IsoDate> {
  const out = new Map<number, IsoDate>()
  if (!oneSubjectPerDay(snapshot)) return out
  const sessions = sessionsOf(topics)
  let work = snapshot
  sessions.forEach((members, s) => {
    const first = topics[members[0]!]!
    const minutes = members.reduce((sum, i) => sum + topics[i]!.est, 0)
    const days = listPlacementDays({ ...DRAFT_INPUT, subject: exam.subject, topic: first.name, minutes }, work, { reserveDate: opts.reserveDate, newSession: true })
    const open = days.filter((d) => !d.rest && !d.revisionDay).map((d) => d.date)
    const target = ((s + 0.5) * open.length) / sessions.length - 0.5
    const distance = (date: IsoDate) => {
      const idx = open.indexOf(date)
      return idx < 0 ? open.length : Math.abs(idx - target)
    }
    let best: { date: IsoDate; over: number; key: number[] } | null = null
    for (const d of days) {
      const key = [...d.key, distance(d.date), d.date === first.suggested ? 0 : 1, d.loadMinutes]
      if (!best || compareKeys(key, best.key) < 0) best = { date: d.date, over: d.over, key }
    }
    if (!best || best.over > 0) return
    for (const i of members) {
      out.set(i, best.date)
      work = { ...work, items: [...work.items, draftItem(-(i + 1), exam, topics[i]!.name, best.date, topics[i]!.est)] }
    }
  })
  return out
}

const DRAFT_INPUT = { kind: 'exam_prep' as const, examId: DRAFT_EXAM_ID }
const MAX_REGROUP_MOVES = 10

/** Same algorithm as distributeTopics, but results stay in input order. */
export function assignTopics(
  topicsIn: TopicInput[],
  exam: { subject: string; title: string; examDate: IsoDate },
  snapshot: ScheduleSnapshot,
  opts: AssignOptions = {}
): { assigned: Assigned[]; dayLoads: Record<IsoDate, number>; regrouped: DisplacedMove[] } {
  const topics: Topic[] = topicsIn.map((t) =>
    typeof t === 'string'
      ? { name: t, est: DEFAULT_ITEM_MINUTES, suggested: null }
      : { name: t.name, est: clampTopicMinutes(t.estMinutes ?? DEFAULT_ITEM_MINUTES), suggested: t.suggested ?? null }
  )
  // Treat the not-yet-saved exam as a real one so the normal placement rules apply.
  const draftSnapshot: ScheduleSnapshot = {
    ...snapshot,
    exams: [...snapshot.exams, { id: DRAFT_EXAM_ID, subject: exam.subject, title: exam.title, examDate: exam.examDate, color: '' }]
  }
  const sharesADay = (result: Assigned[], work: ScheduleSnapshot) => {
    const days = new Map(listPlacementDays(DRAFT_INPUT, work).map((d) => [d.date, d]))
    return result.some((a) => a.date && taskType(a.name) !== 'vocab' && days.get(a.date)?.mixed)
  }

  let base = draftSnapshot
  let assigned = placeTopics(topics, exam, base, opts)
  let regrouped: DisplacedMove[] = []
  // One subject per day: when the topics would have to share a day, try moving other prep together to free days up.
  if (oneSubjectPerDay(snapshot) && sharesADay(assigned, base)) {
    let work = base
    const moves: DisplacedMove[] = []
    for (;;) {
      const freed = freeOneDay(work)
      if (!freed || moves.length + freed.length > MAX_REGROUP_MOVES) break
      moves.push(...freed)
      work = withMoves(work, freed)
      const retry = placeTopics(topics, exam, work, opts)
      if (!sharesADay(retry, work)) {
        base = work
        assigned = retry
        regrouped = moves
        break
      }
    }
  }

  const dayLoads: Record<IsoDate, number> = {}
  for (const a of assigned) if (a.date) dayLoads[a.date] = (dayLoads[a.date] ?? dayLoadMinutes(a.date, base)) + a.est
  return { assigned, dayLoads, regrouped }
}

function placeTopics(topics: Topic[], exam: ExamLike, snapshot: ScheduleSnapshot, opts: AssignOptions): Assigned[] {
  const sessions = placeSessions(topics, exam, snapshot, opts)
  let work: ScheduleSnapshot = { ...snapshot, items: [...snapshot.items, ...[...sessions].map(([i, date]) => draftItem(-(i + 1), exam, topics[i]!.name, date, topics[i]!.est))] }
  const isVocab = (t: Topic) => taskType(t.name) === 'vocab'
  const assigned = topics.map((t, i): Assigned => {
    const inSession = sessions.get(i)
    if (inSession) return { name: t.name, est: t.est, date: inSession }
    const days = listPlacementDays({ ...DRAFT_INPUT, subject: exam.subject, topic: t.name, minutes: t.est }, work, { reserveDate: opts.reserveDate })
    // Evenly spaced target position over the period (index into the allowed days); vocab is spaced among vocab.
    const peers = topics.filter((o) => isVocab(o) === isVocab(t))
    const target = ((peers.indexOf(t) + 0.5) * days.length) / peers.length - 0.5
    let best: { date: IsoDate; key: number[] } | null = null
    days.forEach((d, idx) => {
      const key = [...d.key, d.date === t.suggested ? 0 : 1, d.loadMinutes, Math.abs(idx - target)]
      if (!best || compareKeys(key, best.key) < 0) best = { date: d.date, key }
    })
    const date = (best as { date: IsoDate } | null)?.date ?? null
    if (date) work = { ...work, items: [...work.items, draftItem(-(i + 1), exam, t.name, date, t.est)] }
    return { name: t.name, est: t.est, date }
  })

  // Placing one by one can put a later topic before an earlier one: hand the same days out in topic order, as long
  // as that makes no day fuller than it may be.
  const inOrder = (k: number) => !!assigned[k]!.date && !isVocab(topics[k]!)
  const dates = assigned.flatMap((a, k) => (inOrder(k) ? [a.date!] : [])).sort()
  let n = 0
  const ordered = assigned.map((a, k) => (inOrder(k) ? { ...a, date: dates[n++]! } : a))
  const before = new Map<IsoDate, number>()
  const after = new Map<IsoDate, number>()
  assigned.forEach((a, k) => {
    if (!a.date) return
    before.set(a.date, (before.get(a.date) ?? 0) + a.est)
    after.set(ordered[k]!.date!, (after.get(ordered[k]!.date!) ?? 0) + a.est)
  })
  const fits = dates.every((d) => after.get(d)! <= Math.max(before.get(d) ?? 0, dayBudgetMinutes(d, snapshot) - dayLoadMinutes(d, snapshot)))
  return fits ? ordered : assigned
}

function withMoves(snapshot: ScheduleSnapshot, moves: DisplacedMove[]): ScheduleSnapshot {
  if (!moves.length) return snapshot
  const to = new Map(moves.map((m) => [m.itemId, m.toDate]))
  return { ...snapshot, items: snapshot.items.map((i) => (to.has(i.id) ? { ...i, scheduledDate: to.get(i.id)! } : i)) }
}

/**
 * Moves that empty one day before the new test of exam prep, by putting that day's topics with more of their own
 * subject. Only unpinned, saved topics, and only onto a day that ranks as their own, unshared and within budget.
 */
function freeOneDay(snapshot: ScheduleSnapshot): DisplacedMove[] | null {
  const days = listPlacementDays(DRAFT_INPUT, snapshot).filter((d) => !d.rest && !d.revisionDay && d.mixed)
  for (const day of days) {
    const here = snapshot.items.filter((i) => i.scheduledDate === day.date && i.status === 'pending' && i.kind === 'exam_prep')
    const first = here[0]
    if (!first || here.some((i) => i.id <= 0 || i.examId !== first.examId)) continue
    const rest = here.slice(1).reduce((s, i) => s + i.estMinutes, 0)
    const targets = listPlacementDays({ kind: 'exam_prep', examId: first.examId, itemId: first.id }, snapshot)
      .filter((t) => t.date !== day.date && t.own && !t.mixed && !t.rest && !t.revisionDay && t.loadMinutes + first.estMinutes + rest <= t.budgetMinutes)
      .filter((t) => snapshot.items.filter((i) => i.scheduledDate === t.date && i.status === 'pending' && i.kind === 'exam_prep').length + here.length <= TOPICS_PER_SESSION)
    const distance = (d: IsoDate) => Math.abs(Date.parse(d) - Date.parse(day.date))
    targets.sort((a, b) => compareKeys(a.key, b.key) || distance(a.date) - distance(b.date) || a.date.localeCompare(b.date))
    const to = targets[0]?.date
    if (to) return here.map((i) => ({ itemId: i.id, subject: i.subject, topic: i.topicOrSection, fromDate: day.date, toDate: to, reason: 'regroup' as const }))
  }
  return null
}

export interface AssignOptions {
  /** Day kept free of regular topics (the revision day); used only if nothing else has room. */
  reserveDate?: IsoDate | null
}

// ---------- Revision task (the day before the exam) ----------

export type PlanLocale = 'en' | 'nl'
export const REVISION_TITLES: Record<PlanLocale, string> = { en: 'Revise all topics', nl: 'Alles herhalen' }

export function revisionTitle(locale: string): string {
  return REVISION_TITLES[locale === 'nl' ? 'nl' : 'en']
}

/** Length of a revision session from student settings (default 80 minutes). */
export function revisionMinutes(_date: IsoDate, snapshot: ScheduleSnapshot): number {
  return resolveSettings(snapshot.settings).revisionMinutes
}

/** Default estimate for a newly added item: revision gets revisionMinutes, everything else topicMinutes (40). */
export function defaultNewItemMinutes(topic: string, date: IsoDate, snapshot: ScheduleSnapshot): number {
  return isRevisionName(topic) ? revisionMinutes(date, snapshot) : resolveSettings(snapshot.settings).topicMinutes
}

type ExamLike = { subject: string; title: string; examDate: IsoDate }

function draftItem(id: number, exam: ExamLike, topic: string, date: IsoDate, estMinutes: number): StudyItem {
  const kind = isRevisionName(topic) ? 'revision' : isVocabName(topic) ? 'vocab' : 'exam_prep'
  return { id, scheduledDate: date, subject: exam.subject, kind, topicOrSection: topic, status: 'pending', examId: DRAFT_EXAM_ID, notes: '', estMinutes }
}

function planSnapshot(exam: ExamLike, snapshot: ScheduleSnapshot, items: DraftStudyItem[]): ScheduleSnapshot {
  const synthetic: StudyItem[] = items
    .filter((i) => i.scheduledDate)
    .map((i, k) => draftItem(-(k + 1000), exam, i.topicOrSection, i.scheduledDate!, i.estMinutes ?? DEFAULT_ITEM_MINUTES))
  return {
    ...snapshot,
    items: [...snapshot.items, ...synthetic],
    exams: [...snapshot.exams, { id: DRAFT_EXAM_ID, subject: exam.subject, title: exam.title, examDate: exam.examDate, color: '' }]
  }
}

/**
 * The revision day for an exam: the day before the exam (fixed by 03-scheduling-engine.md).
 * Returns null if that day is in the past or a rest day.
 */
export function findRevisionDay(exam: ExamLike, snapshot: ScheduleSnapshot, items: DraftStudyItem[] = []): IsoDate | null {
  const snap = planSnapshot(exam, snapshot, items)
  const eve = addDays(exam.examDate, -1)
  if (eve < snapshot.today || isNoStudyDay(eve, snap)) return null
  return checkPlacement({ kind: 'revision', examId: DRAFT_EXAM_ID }, eve, snap).ok ? eve : null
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
  const placed = new Map<number, IsoDate>()
  const movers = snapshot.items
    .filter((i) => i.scheduledDate === date && i.kind === 'exam_prep' && i.status === 'pending')
    .sort((a, b) => a.id - b.id)
  const out: DisplacedMove[] = []
  for (const m of movers) {
    const input = { kind: 'exam_prep' as const, examId: m.examId, itemId: m.id }
    const to = findFirstFreeDate(input, snap, { from: snapshot.today, placed })
    if (!to || to === date) continue
    placed.set(m.id, to)
    out.push({ itemId: m.id, subject: m.subject, topic: m.topicOrSection, fromDate: date, toDate: to })
  }
  return out
}

/** Days before the test that get vocab practice: about 3 a week at first, about 4 a week in the last 10 days. */
const VOCAB_DAYS_BEFORE = [1, 2, 4, 6, 8, 9, 11, 13, 16, 18, 20]

/**
 * Languages get short vocab sessions 3-4 times a week in the three weeks before the test, up to the test itself.
 * Each session goes on its day or a neighbouring one, preferably without another language's practice. Never twice a
 * day for one language: a session without a day is left out.
 */
export function addVocabPractice(draft: SyllabusDraft, snapshot: ScheduleSnapshot, locale: string): SyllabusDraft {
  if (!isLanguageSubject(draft.subject) || draft.items.some((i) => isVocabName(i.topicOrSection))) return draft
  const snap = withMoves(planSnapshot(draft, snapshot, draft.items), draft.displaced ?? [])
  const title = VOCAB_TITLES[locale === 'nl' ? 'nl' : 'en']
  const items = [...draft.items]
  const dayLoads = { ...(draft.dayLoads ?? {}) }
  const days = new Map(
    listPlacementDays({ ...DRAFT_INPUT, subject: draft.subject, topic: title, minutes: VOCAB_MINUTES }, snap)
      .filter((d) => !d.rest && !d.vocabClash && !d.over)
      .map((d) => [d.date, d])
  )
  const otherVocab = (date: IsoDate) => snap.items.filter((i) => i.scheduledDate === date && i.status === 'pending' && isVocabItem(i)).length
  for (const before of VOCAB_DAYS_BEFORE) {
    const options = [0, -1, 1]
      .map((shift, order) => ({ date: addDays(draft.examDate, shift - before), order }))
      .filter((o) => days.has(o.date))
      .sort((a, b) => otherVocab(a.date) - otherVocab(b.date) || a.order - b.order)
    const date = options[0]?.date
    if (!date) continue
    days.delete(date)
    items.push({ topicOrSection: title, scheduledDate: date, estMinutes: VOCAB_MINUTES })
    dayLoads[date] = (dayLoads[date] ?? dayLoadMinutes(date, snapshot)) + VOCAB_MINUTES
  }
  items.sort((a, b) => (a.scheduledDate ?? '9999').localeCompare(b.scheduledDate ?? '9999'))
  return { ...draft, items, dayLoads }
}

/** addRevisionTask for a whole draft, keeping dayLoads in step and listing the prep it pushes off the revision day. */
export function addRevisionToDraft(draft: SyllabusDraft, snapshot: ScheduleSnapshot, locale: string): SyllabusDraft {
  return addVocabPractice(withRevision(draft, snapshot, locale), snapshot, locale)
}

function withRevision(draft: SyllabusDraft, snapshot: ScheduleSnapshot, locale: string): SyllabusDraft {
  const items = addRevisionTask(draft.items, draft, snapshot, locale)
  if (items === draft.items) return draft
  const dayLoads = { ...(draft.dayLoads ?? {}) }
  const added = items.find((i) => !draft.items.includes(i))
  if (added?.scheduledDate) {
    dayLoads[added.scheduledDate] = (dayLoads[added.scheduledDate] ?? dayLoadMinutes(added.scheduledDate, snapshot)) + (added.estMinutes ?? 0)
  }
  const regrouped = draft.displaced ?? []
  const revisionMoves = added?.scheduledDate ? displacedByRevision(added.scheduledDate, draft, items, withMoves(snapshot, regrouped)) : []
  // An item that was regrouped and then has to leave the revision day too is still one move.
  const again = new Map(revisionMoves.map((m) => [m.itemId, m]))
  const displaced = [
    ...regrouped.map((m) => (again.has(m.itemId) ? { ...m, toDate: again.get(m.itemId)!.toDate } : m)),
    ...revisionMoves.filter((m) => !regrouped.some((r) => r.itemId === m.itemId))
  ]
  for (const d of revisionMoves) {
    const est = snapshot.items.find((i) => i.id === d.itemId)?.estMinutes ?? DEFAULT_ITEM_MINUTES
    dayLoads[d.fromDate] = Math.max(0, (dayLoads[d.fromDate] ?? 0) - est)
    dayLoads[d.toDate] = (dayLoads[d.toDate] ?? dayLoadMinutes(d.toDate, snapshot)) + est
  }
  return { ...draft, items, dayLoads, ...(displaced.length ? { displaced } : {}) }
}

/** Full exam plan without the AI: topics (revision day reserved) plus the revision task. */
export function planWithRevision(topics: TopicInput[], exam: ExamLike, snapshot: ScheduleSnapshot, locale: string): SyllabusDraft {
  const reserveDate = findRevisionDay(exam, snapshot)
  // Re-planning an existing draft: the generated vocab sessions are added again, not treated as topics.
  if (isLanguageSubject(exam.subject)) {
    topics = topics.filter((t) => !isVocabPracticeName(typeof t === 'string' ? t : t.name))
  }
  return addRevisionToDraft(distributeTopics(topics, exam, snapshot, { reserveDate }), snapshot, locale)
}

/** Keeps only draft dates that still obey the rules; anything else becomes "needs a date". */
export function sanitizeDraft(draft: SyllabusDraft, snapshot: ScheduleSnapshot): SyllabusDraft {
  const probe: ScheduleSnapshot = {
    ...snapshot,
    exams: [...snapshot.exams, { id: DRAFT_EXAM_ID, subject: draft.subject, title: draft.title, examDate: draft.examDate, color: '' }]
  }
  const items = draft.items.map((item) => {
    if (!item.scheduledDate) return item
    const ok = checkPlacement({ kind: 'exam_prep', examId: DRAFT_EXAM_ID }, item.scheduledDate, probe).ok
    return ok ? item : { ...item, scheduledDate: null }
  })
  return { ...draft, items }
}

/** One topic per line. Bullets go; section numbers such as "3.1" stay, they are how students know a topic. */
export function topicLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*•–]+\s*/, '').trim())
    .filter(Boolean)
}
