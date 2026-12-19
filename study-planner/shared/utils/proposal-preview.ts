import type { DayType, IsoDate, ProposedChange, ScheduleSnapshot, StudyItem, StudySession, TaskKind } from '../types/planner'
import { planChanges } from './changes'
import { addDays, dateRange, weekday } from './dates'
import { colorForSubject } from './palette'
import { effectiveDayType, effectiveSession } from './rules'
import { DEFAULT_ITEM_MINUTES, dayBudgetMinutes, dayLoadMinutes, isVocabSession } from './workload'

// What a proposal does to the calendar, day by day, so a kid can see it instead of reading dates:
// which days get something new, what moves away, what else is on those days and whether a day gets too full.

/** new = added here · in = moves here · out = moves away from here · later = no day left · removed = deleted · same = already there. */
export type PreviewMark = 'same' | 'new' | 'in' | 'out' | 'later' | 'removed'

export interface PreviewEntry {
  key: string
  subject: string
  topic: string
  kind: TaskKind
  minutes: number
  color: string
  /** `subject|title` of the exam this task belongs to ('' if none). */
  examKey: string
  mark: PreviewMark
  /** For `in`: where it came from. For `out`: where it goes. */
  otherDate?: IsoDate
}

export interface PreviewExam {
  subject: string
  title: string
  color: string
  examKey: string
  mark: 'same' | 'new' | 'in' | 'out'
}

export interface PreviewDay {
  date: IsoDate
  dayType: DayType
  session: StudySession
  /** Day type or session length is different after the change. */
  dayChanged: boolean
  dayTypeBefore: DayType
  entries: PreviewEntry[]
  exams: PreviewExam[]
  commitments: { name: string; minutes: number }[]
  loadBefore: number
  loadAfter: number
  budget: number
  changed: boolean
}

export interface ProposalPreview {
  today: IsoDate
  /** Monday of the first week shown. */
  from: IsoDate
  /** Sunday of the last week shown. */
  to: IsoDate
  days: PreviewDay[]
  changedDates: IsoDate[]
}

/** Weeks shown at most, so the card stays small. */
const MAX_WEEKS = 8

const lc = (s: string) => s.trim().toLowerCase()
const mondayOf = (d: IsoDate) => addDays(d, -((weekday(d) + 6) % 7))

/**
 * Simulates `changes` on `snapshot` and lists every day from this week to the last day the proposal touches.
 * Null when the changes do not apply (the server would refuse them too).
 */
export function buildProposalPreview(changes: readonly ProposedChange[], snapshot: ScheduleSnapshot, locale = 'en'): ProposalPreview | null {
  const planned = planChanges([...changes], snapshot, { locale, maxChanges: Number.MAX_SAFE_INTEGER })
  if (!planned.ok) return null
  const after = planned.snapshot
  const today = snapshot.today

  const examColor = (s: ScheduleSnapshot, examId: number | null, subject: string) =>
    s.exams.find((e) => e.id === examId)?.color ?? colorForSubject(subject)
  const examKey = (s: ScheduleSnapshot, examId: number | null) => {
    const e = s.exams.find((x) => x.id === examId)
    return e ? `${lc(e.subject)}|${lc(e.title)}` : ''
  }
  // Exam plans are rebuilt with new ids: match those by exam + topic + kind.
  const topicKey = (s: ScheduleSnapshot, i: StudyItem) => `${examKey(s, i.examId)}|${lc(i.subject)}|${lc(i.topicOrSection)}|${i.kind}`

  const beforeOpen = snapshot.items.filter((i) => i.status === 'pending')
  const afterById = new Map(after.items.map((i) => [i.id, i]))
  const beforeIds = new Set(snapshot.items.map((i) => i.id))
  const pairs: { was: StudyItem | null; now: StudyItem | null }[] = []
  const unmatchedBefore = new Map<string, StudyItem[]>()

  for (const was of beforeOpen) {
    const now = afterById.get(was.id)
    if (now) pairs.push({ was, now })
    else {
      const k = topicKey(snapshot, was)
      unmatchedBefore.set(k, [...(unmatchedBefore.get(k) ?? []), was])
    }
  }
  for (const now of after.items) {
    if (now.status !== 'pending') continue
    if (beforeIds.has(now.id)) {
      // Planned again after it had no day.
      const was = snapshot.items.find((i) => i.id === now.id)!
      if (was.status !== 'pending') pairs.push({ was: null, now })
      continue
    }
    const list = unmatchedBefore.get(topicKey(after, now))
    pairs.push({ was: list?.shift() ?? null, now })
  }
  for (const list of unmatchedBefore.values()) for (const was of list) pairs.push({ was, now: null })

  const byDate = new Map<IsoDate, PreviewEntry[]>()
  const changed = new Set<IsoDate>()
  // Exams the proposal touches: their test day is shown too, so the kid sees how close it is.
  const touchedExamIds = new Set<number>()
  const put = (date: IsoDate, e: PreviewEntry, examId: number | null) => {
    if (e.mark !== 'same' && examId != null) touchedExamIds.add(examId)
    if (date < today) return
    byDate.set(date, [...(byDate.get(date) ?? []), e])
    if (e.mark !== 'same') changed.add(date)
  }
  for (const { was, now } of pairs) {
    const base = now ?? was!
    const s = now ? after : snapshot
    const examId = now?.examId ?? (was ? (after.exams.find((e) => examKey(after, e.id) === examKey(snapshot, was.examId))?.id ?? null) : null)
    const entry = {
      key: `${was?.id ?? ''}:${now?.id ?? ''}`,
      subject: base.subject,
      topic: base.topicOrSection,
      kind: base.kind,
      minutes: base.estMinutes ?? DEFAULT_ITEM_MINUTES,
      color: examColor(s, base.examId, base.subject),
      examKey: examKey(s, base.examId)
    }
    if (!was) put(now!.scheduledDate, { ...entry, mark: 'new' }, examId)
    else if (!now) {
      if (!isVocabSession(was)) put(was.scheduledDate, { ...entry, mark: 'removed' }, examId)
    } else if (now.status === 'spillover') put(was.scheduledDate, { ...entry, mark: 'later' }, examId)
    else if (now.status !== 'pending') continue
    else if (now.scheduledDate !== was.scheduledDate) {
      put(was.scheduledDate, { ...entry, key: `${entry.key}:out`, mark: 'out', otherDate: now.scheduledDate }, examId)
      put(now.scheduledDate, { ...entry, mark: 'in', otherDate: was.scheduledDate }, examId)
    } else put(now.scheduledDate, { ...entry, mark: 'same' }, examId)
  }

  const examsByDate = new Map<IsoDate, PreviewExam[]>()
  const putExam = (date: IsoDate, e: PreviewExam) => {
    examsByDate.set(date, [...(examsByDate.get(date) ?? []), e])
    if (e.mark !== 'same') changed.add(date)
  }
  for (const e of after.exams) {
    const was = snapshot.exams.find((x) => x.id === e.id)
    const base = { subject: e.subject, title: e.title, color: e.color, examKey: examKey(after, e.id) }
    if (!was) {
      putExam(e.examDate, { ...base, mark: 'new' })
      touchedExamIds.add(e.id)
    } else if (was.examDate !== e.examDate) {
      putExam(was.examDate, { ...base, mark: 'out' })
      putExam(e.examDate, { ...base, mark: 'in' })
      touchedExamIds.add(e.id)
    } else putExam(e.examDate, { ...base, mark: 'same' })
  }

  for (const o of after.overrides) {
    if (o.date < today) continue
    if (effectiveDayType(o.date, snapshot.overrides) !== o.dayType || effectiveSession(o.date, snapshot.overrides) !== o.session) changed.add(o.date)
  }

  const changedDates = [...changed].sort()
  const touchedExamDates = after.exams.filter((e) => touchedExamIds.has(e.id) && e.examDate >= today).map((e) => e.examDate)
  const last = [...changedDates, ...touchedExamDates].sort().at(-1) ?? today
  const from = mondayOf(today)
  const lastWeek = mondayOf(last)
  const capped = lastWeek > addDays(from, (MAX_WEEKS - 1) * 7) ? addDays(from, (MAX_WEEKS - 1) * 7) : lastWeek
  const to = addDays(capped, 6)

  const order: Record<PreviewMark, number> = { new: 0, in: 1, same: 2, out: 3, later: 4, removed: 5 }
  const days = dateRange(from, to).map((date): PreviewDay => {
    const wd = weekday(date)
    const dayType = effectiveDayType(date, after.overrides)
    const dayTypeBefore = effectiveDayType(date, snapshot.overrides)
    return {
      date,
      dayType,
      dayTypeBefore,
      session: effectiveSession(date, after.overrides),
      dayChanged: dayType !== dayTypeBefore || effectiveSession(date, after.overrides) !== effectiveSession(date, snapshot.overrides),
      entries: (byDate.get(date) ?? []).sort((a, b) => order[a.mark] - order[b.mark]),
      exams: examsByDate.get(date) ?? [],
      commitments: (after.commitments ?? []).filter((c) => c.date === date || c.weekday === wd).map((c) => ({ name: c.name, minutes: c.minutes })),
      loadBefore: dayLoadMinutes(date, snapshot),
      loadAfter: dayLoadMinutes(date, after),
      budget: dayBudgetMinutes(date, after),
      changed: changed.has(date)
    }
  })
  return { today, from, to, days, changedDates }
}
