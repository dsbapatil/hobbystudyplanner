import type { IsoDate, ScheduleSnapshot, TaskKind } from '../types/planner'
import { addDays } from './dates'
import { effectiveDayType, homeworkWindow, vocabDeadline } from './rules'
import { resolveSettings } from './workload'

/** Minimum days ahead for default homework and vocab task generation (01-data-model.md / 03-scheduling-engine.md). */
export const MIN_DEFAULT_HORIZON_DAYS = 14

export interface DefaultTaskDraft {
  date: IsoDate
  kind: Extract<TaskKind, 'homework' | 'vocab'>
  subject: string
  topicOrSection: string
  language: string | null
  estMinutes: number
  examId: null
}

/** Horizon date: max of (last exam date, today + 14 days), or explicit `horizon` if provided. */
export function defaultHorizon(snapshot: ScheduleSnapshot, horizon?: IsoDate): IsoDate {
  if (horizon) return horizon < snapshot.today ? snapshot.today : horizon
  const minEnd = addDays(snapshot.today, MIN_DEFAULT_HORIZON_DAYS)
  let end = minEnd
  for (const e of snapshot.exams) {
    if (e.examDate > end) end = e.examDate
  }
  return end
}

/**
 * Computes the missing default homework and vocab tasks from `snapshot.today` through `horizon` (inclusive).
 * Pure and idempotent: never writes into the past, skips dates that already have a homework/vocab task.
 *
 * - Homework: one per school day (default 80 min). Skipped if a homework task already exists in that day's window.
 * - Vocab: one per non-rest day (default 15 min), rotating through `snapshot.vocabLanguages` in order.
 *   A language stops after its exam date; a language without an exam continues to the horizon.
 */
export function defaultTasks(snapshot: ScheduleSnapshot, horizon?: IsoDate): DefaultTaskDraft[] {
  const end = defaultHorizon(snapshot, horizon)
  const settings = resolveSettings(snapshot.settings)
  const languages = (snapshot.vocabLanguages ?? []).map((l) => l.trim()).filter(Boolean)
  const out: DefaultTaskDraft[] = []

  const existingHomeworkDates = new Set(
    snapshot.items.filter((i) => i.kind === 'homework').map((i) => i.scheduledDate)
  )
  const existingVocabDates = new Set(
    snapshot.items.filter((i) => i.kind === 'vocab').map((i) => i.scheduledDate)
  )

  // Continue vocab rotation cleanly after the most recent existing vocab task (if any).
  let nextLangIdx = 0
  if (languages.length > 0) {
    const lastVocab = [...snapshot.items]
      .filter((i) => i.kind === 'vocab' && i.scheduledDate < snapshot.today && (i.language || i.subject))
      .sort((a, b) => b.scheduledDate.localeCompare(a.scheduledDate))[0]
    if (lastVocab) {
      const lastLang = (lastVocab.language ?? lastVocab.subject).trim().toLowerCase()
      const idx = languages.findIndex((l) => l.toLowerCase() === lastLang)
      if (idx >= 0) nextLangIdx = (idx + 1) % languages.length
    }
  }

  for (let d = snapshot.today; d <= end; d = addDays(d, 1)) {
    const dayType = effectiveDayType(d, snapshot.overrides)

    // 1. Homework: one per school day, unless already present in its window.
    if (dayType === 'school') {
      const win = homeworkWindow(d, snapshot.overrides)
      let hasHomework = false
      for (let wd = win.from; wd <= win.until; wd = addDays(wd, 1)) {
        if (existingHomeworkDates.has(wd)) {
          hasHomework = true
          break
        }
      }
      if (!hasHomework) {
        out.push({
          date: d,
          kind: 'homework',
          subject: 'Homework',
          topicOrSection: 'Homework',
          language: null,
          estMinutes: settings.homeworkMinutes,
          examId: null
        })
        existingHomeworkDates.add(d)
      }
    }

    // 2. Vocab: one per non-rest day, rotating through configured languages that haven't passed their exam.
    if (languages.length > 0 && dayType !== 'rest') {
      if (existingVocabDates.has(d)) {
        // Advance rotation past an existing vocab task on this day if its language is in the list.
        const existing = snapshot.items.find((i) => i.kind === 'vocab' && i.scheduledDate === d)
        if (existing) {
          const cur = (existing.language ?? existing.subject).trim().toLowerCase()
          const idx = languages.findIndex((l) => l.toLowerCase() === cur)
          if (idx >= 0) nextLangIdx = (idx + 1) % languages.length
        }
      } else {
        let chosen: string | null = null
        for (let tries = 0; tries < languages.length; tries++) {
          const candidate = languages[(nextLangIdx + tries) % languages.length]!
          const deadline = vocabDeadline(candidate, snapshot.exams)
          if (!deadline || d <= deadline) {
            chosen = candidate
            nextLangIdx = (nextLangIdx + tries + 1) % languages.length
            break
          }
        }
        if (chosen) {
          out.push({
            date: d,
            kind: 'vocab',
            subject: chosen,
            topicOrSection: `${chosen} vocab`,
            language: chosen,
            estMinutes: settings.vocabMinutes,
            examId: null
          })
          existingVocabDates.add(d)
        }
      }
    }
  }

  return out
}
