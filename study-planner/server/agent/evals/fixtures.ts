import type { Exam, ScheduleSnapshot, StudentProfile, StudyItem, CalendarDayOverride, Topic } from '../../../shared/types/planner'
import { dateRange } from '../../../shared/utils/dates'
import data from './cases.json'
import type { ScheduleExpect } from './schedule'
import type { OpenProposal } from '../types'
import type { UiContext } from '../../../shared/utils/ui-context'

interface FixtureJson {
  today: string
  overrides: CalendarDayOverride[]
  exams: Exam[]
  items: StudyItem[]
  topics?: Topic[]
  fill?: Array<{ from: string; to: string; count: number; examId: number; subject: string }>
}

export interface EvalExpect {
  intent?: string
  noProposal?: boolean
  toolsCalledAll?: string[]
  toolsCalledAny?: string[]
  toolsNotCalled?: string[]
  language?: 'en' | 'nl'
  replyMustMatch?: string
  replyMustNotMatch?: string
  /** Each must appear in what the student gets: the reply, or note text Levi offers on a card. So it holds however Levi delivers a note. */
  contentMustMatch?: string[]
  /** The proposal adds text to the note of this task, and it matches. */
  addsNote?: { itemId: number; match: string }
  /** The place Levi opens with show_screen; only the fields given are compared. */
  screen?: Record<string, string | number>
  maxReplyChars?: number
  /** The day is busy: the proposal must move exam prep (update_item with a new date) or Levi must ask a question without proposing. */
  moveOrAsk?: boolean
  /** Applies the proposal to the fixture and checks the resulting calendar (see schedule.ts). */
  schedule?: ScheduleExpect
}

export interface EvalCase {
  id: string
  fixture: string
  profile: string
  message: string
  history?: Array<{ role: 'user' | 'assistant'; text: string }>
  /** The options card on the student's screen. */
  openProposal?: OpenProposal
  /** What the student has on screen. */
  uiContext?: UiContext
  expect: EvalExpect
}

export function loadFixture(name: string): ScheduleSnapshot {
  const fx = (data.fixtures as unknown as Record<string, FixtureJson>)[name]
  if (!fx) throw new Error(`Unknown fixture ${name}`)
  const items: StudyItem[] = structuredClone(fx.items).map((raw) => {
    const i = raw as StudyItem & { category?: string }
    const kind = (i.kind ?? (i.category === 'next_day_prep' ? 'homework' : i.category) ?? 'exam_prep') as StudyItem['kind']
    return { ...i, kind, notes: i.notes ?? '', estMinutes: i.estMinutes ?? 40 }
  })
  const overrides: CalendarDayOverride[] = structuredClone(fx.overrides).map((raw) => {
    const o = raw as CalendarDayOverride & { maxSlots?: number }
    const dayType = o.maxSlots === 0 ? 'rest' : o.dayType
    return { date: o.date, dayType, session: o.session ?? 'normal', ...(o.remark ? { remark: o.remark } : {}) }
  })
  let nextId = Math.max(1000, ...items.map((i) => i.id + 1))
  for (const f of fx.fill ?? []) {
    for (const date of dateRange(f.from, f.to)) {
      for (let k = 0; k < f.count; k++) {
        items.push({ id: nextId++, scheduledDate: date, subject: f.subject, kind: 'exam_prep', topicOrSection: `Filler ${k + 1}`, status: 'pending', examId: f.examId, notes: '', estMinutes: 40 })
      }
    }
  }
  return { today: fx.today, overrides, exams: structuredClone(fx.exams), items, ...(fx.topics ? { topics: structuredClone(fx.topics) } : {}) }
}

export function loadProfile(name: string): StudentProfile {
  const p = (data.profiles as unknown as Record<string, Partial<StudentProfile>>)[name]
  if (!p) throw new Error(`Unknown profile ${name}`)
  return { vocabLanguages: [], ...structuredClone(p) } as StudentProfile
}

export const FIXTURE_NAMES = Object.keys(data.fixtures)
export const PROFILE_NAMES = Object.keys(data.profiles)
export const EVAL_CASES = data.cases as unknown as EvalCase[]
