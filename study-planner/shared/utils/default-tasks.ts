import type { IsoDate, ScheduleSnapshot, TaskKind } from '../types/planner'
import { addDays } from './dates'
import { effectiveDayType, vocabDeadline } from './rules'
import { resolveSettings } from './workload'

/** Minimum days ahead for default vocab task generation (01-data-model.md / 03-scheduling-engine.md). */
export const MIN_DEFAULT_HORIZON_DAYS = 14

export interface DefaultTaskDraft {
  date: IsoDate
  kind: Extract<TaskKind, 'vocab'>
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
 * Computes the missing default vocab tasks from `snapshot.today` through `horizon` (inclusive).
 * Pure and idempotent: never writes into the past, skips dates that already have a vocab task.
 * Homework is never generated: only the student knows what it is (DailyCheckinCard reminds them to add it).
 *
 * - Vocab: one per non-rest day (default 15 min), rotating through `snapshot.vocabLanguages` in order.
 *   A language stops after its exam date; a language without an exam continues to the horizon.
 */
export function defaultTasks(snapshot: ScheduleSnapshot, horizon?: IsoDate): DefaultTaskDraft[] {
  const end = defaultHorizon(snapshot, horizon)
  const settings = resolveSettings(snapshot.settings)
  const languages = (snapshot.vocabLanguages ?? []).map((l) => l.trim()).filter(Boolean)
  const out: DefaultTaskDraft[] = []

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

    // Vocab: one per non-rest day, rotating through configured languages that haven't passed their exam.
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
