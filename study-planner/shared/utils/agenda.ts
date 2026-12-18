import type { IsoDate, ScheduleSnapshot, StudyItem } from '../types/planner'
import { evaluateRules } from './agenda-rules'
import { addDays } from './dates'
import { checkPlacement, isNoStudyDay } from './rules'
import { compareKeys } from './day-score'
import { findFirstFreeDate, listPlacementDays } from './slots'
import { dayBudgetMinutes, dayLoadMinutes, isRevisionItem, isVocabName } from './workload'

/**
 * The agenda check. Any change to the agenda (a test moves, a sick week, a new activity, different study hours)
 * can break other things. Given the agenda before and after the requested change, this finds what broke and works
 * out the knock-on moves. Pure and deterministic: the agent never calculates consequences itself.
 */

export type RepairReason = 'after_test' | 'no_study_day' | 'revision_follows_test' | 'day_too_full' | 'student_rule'

export interface Repair {
  itemId: number
  subject: string
  topic: string
  from: IsoDate
  /** null = there is no allowed day left before the test, so it would be parked. */
  to: IsoDate | null
  reason: RepairReason
}

/**
 * clean      = nothing else has to change
 * fixed      = other items have to move, and they all fit
 * tight      = it works, but some days end up fuller than this student's budget
 * doesnt_fit = some study work has no day left before its test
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

const isOpenPrep = (i: StudyItem, today: IsoDate) => i.category === 'exam_prep' && i.status === 'pending' && i.scheduledDate >= today

/** Does one of the student's own `never` rules rule out this item on its date? */
export function breaksNeverRule(item: StudyItem, snapshot: ScheduleSnapshot): boolean {
  if (!snapshot.rules?.length) return false
  const task = { id: item.id, subject: item.subject, topic: item.topicOrSection, category: item.category, minutes: item.estMinutes, date: item.scheduledDate, examId: item.examId }
  return evaluateRules(task, item.scheduledDate, snapshot, snapshot.rules).never.length > 0
}

const excess = (date: IsoDate, s: ScheduleSnapshot) => Math.max(0, dayLoadMinutes(date, s) - dayBudgetMinutes(date, s))

export function checkAgenda(before: ScheduleSnapshot, requested: ScheduleSnapshot): AgendaCheck {
  const today = requested.today
  const repairs: Repair[] = []
  let after = requested

  const move = (item: StudyItem, to: IsoDate | null, reason: RepairReason) => {
    after = { ...after, items: after.items.map((i) => (i.id === item.id ? { ...i, ...(to ? { scheduledDate: to } : { status: 'spillover' as const }) } : i)) }
    repairs.push({ itemId: item.id, subject: item.subject, topic: item.topicOrSection, from: item.scheduledDate, to, reason })
  }

  const previous = new Map(before.items.map((i) => [i.id, i]))
  const examBefore = new Map(before.exams.map((e) => [e.id, e]))

  // 1. A test moved: its revision session goes to the last possible day before the new date.
  for (const exam of requested.exams) {
    const old = examBefore.get(exam.id)
    if (!old || old.examDate === exam.examDate) continue
    for (const item of after.items.filter((i) => i.examId === exam.id && isRevisionItem(i) && i.id > 0 && !i.pinned)) {
      const days = listPlacementDays({ category: 'exam_prep', examId: exam.id, itemId: item.id }, after).filter((d) => !d.rest)
      const to = days.at(-1)?.date ?? null
      if (to !== item.scheduledDate) move(item, to, 'revision_follows_test')
    }
  }

  // 2. Study work that can no longer happen where it is: on or after its test, or on a day without studying.
  for (const id of after.items.map((i) => i.id)) {
    const item = after.items.find((i) => i.id === id)!
    if (!isOpenPrep(item, today) || id <= 0 || item.pinned) continue
    const input = { category: item.category, examId: item.examId, itemId: id }
    const check = checkPlacement(input, item.scheduledDate, after)
    const was = previous.get(id)
    if (check.ok) {
      // A new rule (or a day that filled up) can rule out where the item is now. What was asked for stays.
      if (was && was.scheduledDate === item.scheduledDate && breaksNeverRule(item, after) && !breaksNeverRule(was, before)) {
        move(item, findFirstFreeDate(input, after, { from: today }), 'student_rule')
      }
      continue
    }
    if (check.error !== 'after_exam_deadline' && check.error !== 'no_study_day') continue
    // Already broken before this change: not a consequence of it.
    if (was && !checkPlacement(input, was.scheduledDate, before).ok) continue
    // Vocab practice is never doubled up for one language: without a free day it is dropped.
    const to = isVocabName(item.topicOrSection)
      ? (listPlacementDays(input, after, { from: today }).filter((d) => !d.rest && !d.vocabClash).sort((x, y) => compareKeys(x.key, y.key))[0]?.date ?? null)
      : findFirstFreeDate(input, after, { from: today })
    move(item, to, check.error === 'no_study_day' ? 'no_study_day' : 'after_test')
  }

  // 3. Days that got too full. What the student asked for stays put; other prep makes room where it fits.
  const asked = new Set(requested.items.filter((i) => previous.get(i.id)?.scheduledDate !== i.scheduledDate).map((i) => i.id))
  const fullDays: IsoDate[] = []
  const dates = [...new Set(after.items.filter((i) => i.status === 'pending' && i.scheduledDate >= today).map((i) => i.scheduledDate))].sort()
  for (const date of dates) {
    if (excess(date, after) <= excess(date, before) || isNoStudyDay(date, after)) continue
    const candidates = after.items
      .filter((i) => isOpenPrep(i, today) && i.scheduledDate === date && i.id > 0 && !i.pinned && !asked.has(i.id) && !isRevisionItem(i) && !isVocabName(i.topicOrSection))
      .sort((a, b) => b.id - a.id)
    for (const item of candidates) {
      if (excess(date, after) <= excess(date, before)) break
      const days = listPlacementDays({ category: 'exam_prep', examId: item.examId, itemId: item.id }, after)
        .filter((d) => d.date !== date && !d.rest && !d.revisionDay && d.over === 0)
      // The best day with room; the nearest among equals, later before earlier at the same distance.
      const distance = (d: IsoDate) => Math.abs(Date.parse(d) - Date.parse(date))
      days.sort((a, b) => compareKeys(a.key, b.key) || distance(a.date) - distance(b.date) || b.date.localeCompare(a.date))
      if (days[0]) move(item, days[0].date, 'day_too_full')
    }
    if (excess(date, after) > excess(date, before)) fullDays.push(date)
  }

  const status: AgendaStatus = repairs.some((r) => r.to === null) ? 'doesnt_fit' : fullDays.length ? 'tight' : repairs.length ? 'fixed' : 'clean'
  return { status, repairs, fullDays, after }
}

/** Compact description for the agent. */
export function describeAgendaCheck(check: AgendaCheck): Record<string, unknown> {
  const why: Record<RepairReason, string> = {
    after_test: 'it would be on or after the test',
    no_study_day: 'there is no studying that day',
    revision_follows_test: 'revision goes right before the test',
    day_too_full: 'that day got too full',
    student_rule: 'it would break one of the student\'s own rules'
  }
  return {
    status: check.status,
    ...(check.repairs.length ? { also_changes: check.repairs.map((r) => (r.to ? `${r.subject} "${r.topic}": ${r.from} -> ${r.to} (${why[r.reason]})` : `${r.subject} "${r.topic}": no day left before the test, gets parked`)) } : {}),
    ...(check.fullDays.length ? { days_that_get_too_full: check.fullDays } : {}),
    next: NEXT[check.status]
  }
}

const NEXT: Record<AgendaStatus, string> = {
  clean: 'Nothing else is affected.',
  fixed: 'The knock-on changes are already on the same card. Do not add moves of your own.',
  tight: 'It works but those days get heavy. Tell the student in a few words.',
  doesnt_fit: 'Not everything fits before the test. Do not pretend it does: tell the student and give them two easy choices.'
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

