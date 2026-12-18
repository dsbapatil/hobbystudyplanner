import type { IsoDate, ScheduleSnapshot, StudyItem } from '../types/planner'
import { evaluateRules } from './agenda-rules'
import { addDays } from './dates'
import { checkPlacement, examById, homeworkWindow, isNoStudyDay } from './rules'
import { compareKeys } from './day-score'
import { findFirstFreeDate, listPlacementDays } from './slots'
import { dayBudgetMinutes, dayLoadMinutes, isRevisionItem, isVocabItem } from './workload'

/**
 * The agenda check. Any change to the agenda (a test moves, a rest day, a new commitment, different settings)
 * can break other things. Given the agenda before and after the requested change, this finds what broke and works
 * out the knock-on moves. Pure and deterministic: the agent never calculates consequences itself.
 */

export type RepairReason = 'after_test' | 'no_study_day' | 'revision_follows_test' | 'day_too_full' | 'student_rule' | 'homework_window'

export interface Repair {
  itemId: number
  subject: string
  topic: string
  from: IsoDate
  /** null = there is no allowed day left, so it cannot be placed. */
  to: IsoDate | null
  reason: RepairReason
}

/**
 * clean      = nothing else has to change
 * fixed      = other items have to move, and they all fit
 * tight      = it works, but some days end up fuller than their session budget
 * doesnt_fit = some work has no allowed day left
 */
export type AgendaStatus = 'clean' | 'fixed' | 'tight' | 'doesnt_fit'

export interface AgendaCheck {
  status: AgendaStatus
  /** Knock-on changes, in the order they were worked out. */
  repairs: Repair[]
  /** Days that are over their budget because of this change and could not be relieved. */
  fullDays: IsoDate[]
  /** The agenda with the requested change and the repairs applied. */
  after: ScheduleSnapshot
}

const isOpenPrep = (i: StudyItem, today: IsoDate) => i.kind === 'exam_prep' && i.status === 'pending' && i.scheduledDate >= today

/** Does one of the student's own `never` rules rule out this item on its date? */
export function breaksNeverRule(item: StudyItem, snapshot: ScheduleSnapshot): boolean {
  if (!snapshot.rules?.length) return false
  const task = { id: item.id, subject: item.subject, topic: item.topicOrSection, kind: item.kind, minutes: item.estMinutes, date: item.scheduledDate, examId: item.examId }
  return evaluateRules(task, item.scheduledDate, snapshot, snapshot.rules).never.length > 0
}

const excess = (date: IsoDate, s: ScheduleSnapshot) => Math.max(0, dayLoadMinutes(date, s) - dayBudgetMinutes(date, s))

export function checkAgenda(
  before: ScheduleSnapshot,
  requested: ScheduleSnapshot,
  holdIds: ReadonlySet<number> = new Set()
): AgendaCheck {
  const today = requested.today
  const repairs: Repair[] = []
  let after = requested

  const move = (item: StudyItem, to: IsoDate | null, reason: RepairReason) => {
    after = { ...after, items: after.items.map((i) => (i.id === item.id ? { ...i, ...(to ? { scheduledDate: to } : { status: 'spillover' as const }) } : i)) }
    repairs.push({ itemId: item.id, subject: item.subject, topic: item.topicOrSection, from: item.scheduledDate, to, reason })
  }

  const previous = new Map(before.items.map((i) => [i.id, i]))
  const examBefore = new Map(before.exams.map((e) => [e.id, e]))

  // 1. A test moved: its revision session goes to the day before the new exam date.
  for (const exam of requested.exams) {
    const old = examBefore.get(exam.id)
    if (!old || old.examDate === exam.examDate) continue
    const revDate = addDays(exam.examDate, -1)
    for (const item of after.items.filter((i) => i.examId === exam.id && isRevisionItem(i) && i.id > 0 && !holdIds.has(i.id))) {
      const to = revDate >= today && !isNoStudyDay(revDate, after) ? revDate : null
      if (to !== item.scheduledDate) move(item, to, 'revision_follows_test')
    }
  }

  // 2. Tasks that can no longer happen where they are: rest day, past deadline, outside homework window, or new student `never` rule.
  for (const id of after.items.map((i) => i.id)) {
    const item = after.items.find((i) => i.id === id)!
    if (item.status !== 'pending' || item.scheduledDate < today || id <= 0 || holdIds.has(id)) continue
    if (item.kind === 'revision') continue
    const was = previous.get(id)
    const input = { kind: item.kind, examId: item.examId, itemId: id, language: item.language, subject: item.subject }
    const hardCheck = checkPlacement(input, item.scheduledDate, after)
    const onRest = isNoStudyDay(item.scheduledDate, after)
    const wasOnRest = was ? isNoStudyDay(was.scheduledDate, before) : false

    if (onRest && !wasOnRest) {
      if (item.kind === 'homework') {
        const win = homeworkWindow(item.scheduledDate, before.overrides)
        const to = findFirstFreeDate(input, after, { from: win.from < today ? today : win.from, until: win.until })
        move(item, to, 'no_study_day')
      } else if (item.kind === 'vocab') {
        const to = listPlacementDays(input, after, { from: today }).filter((d) => !d.rest && !d.vocabClash).sort((x, y) => compareKeys(x.key, y.key))[0]?.date ?? null
        move(item, to, 'no_study_day')
      } else {
        move(item, findFirstFreeDate(input, after, { from: today }), 'no_study_day')
      }
      continue
    }

    if (!hardCheck.ok) {
      if (was && !checkPlacement(input, was.scheduledDate, before).ok) continue
      if (hardCheck.error === 'after_exam_deadline') {
        const to = isVocabItem(item)
          ? (listPlacementDays(input, after, { from: today }).filter((d) => !d.rest && !d.vocabClash).sort((x, y) => compareKeys(x.key, y.key))[0]?.date ?? null)
          : findFirstFreeDate(input, after, { from: today })
        move(item, to, 'after_test')
      } else if (hardCheck.error === 'homework_window') {
        const win = homeworkWindow(item.scheduledDate, after.overrides)
        const to = findFirstFreeDate(input, after, { from: win.from < today ? today : win.from, until: win.until })
        move(item, to, 'homework_window')
      }
      continue
    }

    if (was && was.scheduledDate === item.scheduledDate && breaksNeverRule(item, after) && !breaksNeverRule(was, before)) {
      move(item, findFirstFreeDate(input, after, { from: today }), 'student_rule')
    }
  }

  // 3. Days that got too full. What the student asked for stays put; other exam prep makes room (later exams move first).
  const asked = new Set([...holdIds, ...requested.items.filter((i) => previous.get(i.id)?.scheduledDate !== i.scheduledDate).map((i) => i.id)])
  const fullDays: IsoDate[] = []
  const dates = [...new Set(after.items.filter((i) => i.status === 'pending' && i.scheduledDate >= today).map((i) => i.scheduledDate))].sort()
  for (const date of dates) {
    if (excess(date, after) <= excess(date, before) || isNoStudyDay(date, after)) continue
    const candidates = after.items
      .filter((i) => isOpenPrep(i, today) && i.scheduledDate === date && i.id > 0 && !asked.has(i.id))
      .sort((a, b) => {
        const ea = examById(a.examId, after.exams)?.examDate ?? ''
        const eb = examById(b.examId, after.exams)?.examDate ?? ''
        return eb.localeCompare(ea) || b.id - a.id
      })
    for (const item of candidates) {
      if (excess(date, after) <= excess(date, before)) break
      const days = listPlacementDays({ kind: 'exam_prep', examId: item.examId, itemId: item.id }, after)
        .filter((d) => d.date !== date && !d.rest && !d.revisionDay && d.over === 0)
      const distance = (d: IsoDate) => Math.abs(Date.parse(d) - Date.parse(date))
      days.sort((a, b) => compareKeys(a.key, b.key) || distance(a.date) - distance(b.date) || b.date.localeCompare(a.date))
      if (days[0]) move(item, days[0].date, 'day_too_full')
    }
    if (excess(date, after) > excess(date, before)) fullDays.push(date)
  }

  const status: AgendaStatus = repairs.some((r) => r.to === null) ? 'doesnt_fit' : fullDays.length ? 'tight' : repairs.length ? 'fixed' : 'clean'
  return { status, repairs, fullDays, after }
}

/** Days after `today` that exceed their budget in `after` but not in `before`. Used for new exam plans. */
export function newlyFullDays(before: ScheduleSnapshot, after: ScheduleSnapshot): IsoDate[] {
  const out: IsoDate[] = []
  const last = after.items.reduce((max, i) => (i.scheduledDate > max ? i.scheduledDate : max), after.today)
  for (let d = after.today; d <= last; d = addDays(d, 1)) {
    if (excess(d, after) > excess(d, before)) out.push(d)
  }
  return out
}

