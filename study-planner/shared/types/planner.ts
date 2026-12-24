// Shared domain types (the "ontology") used by the app UI, the server API and the agent tools.
// Convention: camelCase in TypeScript, snake_case in the database (mapped in server/utils/db.ts).

/** Calendar date in local time, always formatted YYYY-MM-DD. */
export type IsoDate = string

export type DayType = 'school' | 'weekend' | 'vacation' | 'rest'
export type StudySession = 'normal' | 'extended' | 'max'
export type TaskKind = 'homework' | 'vocab' | 'exam_prep' | 'revision'
/** Transitional alias for TaskKind. */
/**
 * pending   = to do on its scheduled date
 * done      = finished
 * spillover = not finished in time, or no day left; stays visible on its old date, uses no study time
 *
 * Kind rules (01-data-model.md / 03-scheduling-engine.md):
 * homework  = added by the student (80 min), never generated; movable from its school day up to the day before the next school day
 * vocab     = one default per generated day (10 min), language rotated; movable up to and including that language's exam date
 * exam_prep = one per exam topic (40 min); strictly before its exam; freely reshuffled by the engine
 * revision  = whole-subject revision (80 min); fixed to the day before its exam
 */
export type ItemStatus = 'pending' | 'done' | 'spillover'

/** A stored override for one date. Dates without an override use the weekday default (or 'rest' on public holidays). */
export interface CalendarDayOverride {
  date: IsoDate
  dayType: DayType
  session: StudySession
  remark?: string
}

export interface Topic {
  id: number
  subject: string
  name: string
  studyNote: string
}

export interface Exam {
  id: number
  subject: string
  title: string
  examDate: IsoDate
  color: string
}

export interface StudyItem {
  id: number
  scheduledDate: IsoDate
  subject: string
  kind: TaskKind
  topicOrSection: string
  topicId?: number | null
  /** For `vocab` tasks: the language name, e.g. "Dutch". */
  language?: string | null
  status: ItemStatus
  examId: number | null
  /** Short task instructions, e.g. "Exercise 4, p.32". */
  description?: string
  notes: string
  /** Estimated study time in minutes (10..240). Set by the engine, never typed by the student. */
  estMinutes: number
}

/** Alias matching docs/design/01-data-model.md. */
export type Task = StudyItem

export const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number]

/**
 * Per-student duration and session settings. Defaults come from adaptive-study-scheduling-rules.md section 3:
 * homework 80, vocab 10, topic 40, revision 80;
 * school normal 130, weekend/vacation normal 170, extended 170, day before exam 170, max 240;
 * oneSubjectPerDay true.
 */
export interface StudentSettings {
  homeworkMinutes?: number
  vocabMinutes?: number
  topicMinutes?: number
  revisionMinutes?: number
  schoolSessionMinutes?: number
  weekendSessionMinutes?: number
  extendedSessionMinutes?: number
  revisionDayMinutes?: number
  maxSessionMinutes?: number
  oneSubjectPerDay?: boolean
}

/** Per-student settings the scheduling engine runs on. */
export type EngineConstraints = StudentSettings

/** Something that takes part of a day: swimming every Tuesday, a playdate on the 18th. */
export interface Commitment {
  id: number
  name: string
  /** How much study time it takes away. */
  minutes: number
  /** 0 = Sunday … 6 = Saturday, for a weekly activity. Exactly one of weekday / date is set. */
  weekday: number | null
  date: IsoDate | null
}

export const MEMORY_CATEGORIES = ['preference', 'strength', 'difficulty', 'like', 'dislike', 'schedule'] as const
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number]

/** A permanent user-scoped fact Levi remembers about the student across sessions. */
export interface StudentMemory {
  id: number
  category: MemoryCategory
  content: string
}

/** Everything the deterministic rules need to reason about the schedule. */
export interface ScheduleSnapshot {
  today: IsoDate
  overrides: CalendarDayOverride[]
  exams: Exam[]
  topics?: Topic[]
  items: StudyItem[]
  /** Student session and duration settings. */
  settings?: StudentSettings
  /** Ordered language names driving daily vocab rotation (e.g. ['English', 'Dutch']). */
  vocabLanguages?: string[]
  commitments?: Commitment[]
  /** The student's own scheduling rules (agenda_rules rows). `condition` is a rule expression, see 03-scheduling-engine.md. */
  rules?: { id: number; action: 'never' | 'avoid' | 'prefer'; condition: string; remark: string }[]
}

/** Computed view of a single day. */
export interface DayInfo {
  date: IsoDate
  dayType: DayType
  session: StudySession
  capacityMinutes: number
  loadMinutes: number
  freeMinutes: number
  isRevisionDay: boolean
  remark?: string
}

// ---------- UI text (English / Dutch) ----------

export type Locale = 'en' | 'nl'

/**
 * Text shown to the student. Rules produce translation keys (translated in the UI);
 * the agent already replies in the student's language, so it produces plain text.
 */
export type UiText = { key: string; params?: Record<string, string | number> } | { text: string }

export interface StudentProfile {
  name: string
  /** School year / grade, e.g. "3 havo". */
  schoolYear: string
  locale: Locale
  /** Subjects the student takes, used for suggestions and colors. */
  subjects: string[]
  /** Ordered language names driving daily vocab rotation. */
  vocabLanguages: string[]
  /** Free notes for the agent, e.g. "finds maths hard, prefers short sessions". */
  notes: string
  /** Per-student study session and duration settings. */
  settings?: StudentSettings
}

// ---------- Proposals (built by rules or the agent, applied only after the student approves) ----------

export interface ItemMove {
  itemId: number
  /** New date; omit to keep the current date (e.g. when only parking). */
  newDate?: IsoDate
  newStatus: ItemStatus
}

export interface DraftStudyItem {
  topicOrSection: string
  /** null = no free slot before the exam; the student must pick a date or drop it. */
  scheduledDate: IsoDate | null
  /** Estimated minutes for this topic (30..120 from the planner); default applied on save. */
  estMinutes?: number
}

/** Existing exam prep that moves when the exam is saved: off its revision day, or to keep one subject per day. */
export interface DisplacedMove {
  /** `regroup` = moved to free a day for the new exam's subject. Absent = it was on the revision day. */
  reason?: 'regroup'
  itemId: number
  subject: string
  topic: string
  fromDate: IsoDate
  toDate: IsoDate
}

export interface SyllabusDraft {
  subject: string
  title: string
  examDate: IsoDate
  items: DraftStudyItem[]
  /** Planned minutes per used day after distribution (existing work + this exam's topics). */
  dayLoads?: Record<IsoDate, number>
  /** Other exam prep moved off the revision day; applied together with the exam. */
  displaced?: DisplacedMove[]
}

/** One edit the student can apply after reviewing it. `summary` is a short plain-text sentence in the student's locale. */
export type ProposedChange =
  | { op: 'add_item'; summary: string; item: { date: IsoDate; subject: string; kind: TaskKind; topicOrSection: string; examId: number | null; language?: string | null; description?: string; notes?: string; estMinutes?: number } }
  | { op: 'update_item'; summary: string; itemId: number; patch: { topicOrSection?: string; scheduledDate?: IsoDate; description?: string; notes?: string; addNote?: string; subject?: string; kind?: TaskKind; language?: string | null; examId?: number | null; status?: ItemStatus } }
  | { op: 'delete_item'; summary: string; itemId: number }
  | { op: 'add_exam'; summary: string; exam: { subject: string; title: string; examDate: IsoDate; color?: string; topics: string[] } }
  | { op: 'update_exam'; summary: string; examId: number; patch: { title?: string; subject?: string; examDate?: IsoDate; color?: string } }
  | { op: 'set_exam_scope'; summary: string; examId: number; topics: string[] }
  | { op: 'delete_exam'; summary: string; examId: number }
  | { op: 'set_day'; summary: string; startDate: IsoDate; endDate: IsoDate; dayType?: DayType; session?: StudySession; remark?: string }
  | { op: 'rename_subject'; summary: string; from: string; to: string }
  | { op: 'add_commitment'; summary: string; commitment: { name: string; minutes: number; weekday: number | null; date: IsoDate | null } }
  | { op: 'delete_commitment'; summary: string; commitmentId: number }
  | { op: 'set_constraints'; summary: string; constraints: EngineConstraints }
  | { op: 'set_rule'; summary: string; action: 'never' | 'avoid' | 'prefer'; condition: string; remark: string }
  | { op: 'remove_rule'; summary: string; ruleId: number }

// ---------- Home screen ----------

/** What the app decides about the home screen by rule: which day, what the banner says, what the assistant opens with. */
export interface HomeState {
  /** The date the checklist shows. Defaults to today. */
  focusDate: IsoDate
  banner: UiText | null
  assistantPrompt: UiText | null
}

/** Every trigger of the home rules, from the app or the student. */
export type HomeEvent =
  | { type: 'opened' | 'task_changed' | 'day_completed' | 'progress_made' | 'reset' }
  | { type: 'plan_saved'; what: 'plan' | 'exam' }
  | { type: 'date_selected' | 'day_type_changed'; date: IsoDate }
  | { type: 'day_session_changed'; date: IsoDate; session: StudySession }
  | { type: 'agent_reply'; replyText: string; focusDate?: IsoDate }

/** What the agent may ask the app to do besides showing a Screen: look at the calendar, on a date. */
export interface AgentUiAction {
  view: 'calendar'
  focusDate?: IsoDate
}

// ---------- API envelope ----------

/** `index` is set by /api/agenda/schedule: position of the change that failed. */
export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: string; index?: number }
