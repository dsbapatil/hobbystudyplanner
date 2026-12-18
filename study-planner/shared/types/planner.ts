// Shared domain types (the "ontology") used by the app UI, the server API and the agent tools.
// Convention: camelCase in TypeScript, snake_case in the database (mapped in server/utils/db.ts).

/** Calendar date in local time, always formatted YYYY-MM-DD. */
export type IsoDate = string

export type DayType = 'school' | 'weekend' | 'vacation'
export type ItemCategory = 'homework' | 'next_day_prep' | 'exam_prep'
/**
 * pending   = to do on its scheduled date
 * done      = finished
 * spillover = parked on the catch-up list; keeps its date for history, uses no slot
 *
 * Category rules:
 * homework      = fixed to its day (never moved or reshuffled); any day type
 * next_day_prep = optional; school days and weekends (not vacation); never needed for "day complete"
 * exam_prep     = any day, strictly before its exam; the only category that is reshuffled
 */
export type ItemStatus = 'pending' | 'done' | 'spillover'

/** A stored override for one date. Dates without an override use the weekday default. */
export interface CalendarDayOverride {
  date: IsoDate
  dayType: DayType
  maxSlots: number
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
  category: ItemCategory
  topicOrSection: string
  status: ItemStatus
  examId: number | null
  notes: string
  /** Estimated study time in minutes (15..240). Used for workload-aware planning. */
  estMinutes: number
  /** The student overrode a rule for this task: the scheduling engine leaves it alone. */
  pinned?: boolean
}

export const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number]

/**
 * How many ~40-minute sessions a day usually holds, per day type and optionally per weekday
 * (e.g. { school: 2, weekend: 4, mon: 1 }). A guideline, except 0 which means "no studying".
 */
export type DefaultSlots = Partial<Record<DayType | WeekdayKey, number>> & {
  /** Length of the revision session before a test, in minutes. Default 120. */
  revisionMinutes?: number
  /** 1 = this student prefers one subject per day when the engine reshuffles. */
  oneSubjectPerDay?: number
}

/**
 * The per-student settings the scheduling engine runs on. Stored together as `defaultSlots`,
 * so everything that already receives the snapshot gets them.
 */
export type EngineConstraints = DefaultSlots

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
  items: StudyItem[]
  /** Optional student-preferred default slot caps per day type (school / weekend / vacation). */
  defaultSlots?: DefaultSlots
  commitments?: Commitment[]
  /** The student's own scheduling rules (agenda_rules rows). `condition` is a rule expression, see spec 6.1.3. */
  rules?: { id: number; action: 'never' | 'avoid' | 'prefer'; condition: string; remark: string }[]
}

/** Computed view of a single day. */
export interface DayInfo {
  date: IsoDate
  dayType: DayType
  maxSlots: number
  used: number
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
  /** Free notes for the agent, e.g. "finds maths hard, prefers short sessions". */
  notes: string
  /** Optional per-day-type default study slot caps (school / weekend / vacation). */
  defaultSlots?: DefaultSlots
  /** Long-term memories captured for this student. */
  memories?: StudentMemory[]
}

// ---------- Proposals (built by rules or the agent, applied only after the student approves) ----------

export interface ItemMove {
  itemId: number
  /** New date; omit to keep the current date (e.g. when only parking). */
  newDate?: IsoDate
  newStatus: ItemStatus
}

export type ReshuffleStrategy = 'fill_next' | 'spread' | 'park' | 'custom'

export interface ReshuffleOption {
  id: string
  strategy: ReshuffleStrategy
  title: UiText
  description: UiText
  moves: ItemMove[]
  /** Items this option could not fit before their deadline (they are parked instead). */
  unplacedItemIds: number[]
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
  | { op: 'add_item'; summary: string; item: { date: IsoDate; subject: string; category: ItemCategory; topicOrSection: string; examId: number | null; notes?: string; estMinutes?: number } }
  | { op: 'update_item'; summary: string; itemId: number; patch: { topicOrSection?: string; scheduledDate?: IsoDate; notes?: string; subject?: string; category?: ItemCategory; examId?: number | null; status?: ItemStatus } }
  | { op: 'delete_item'; summary: string; itemId: number }
  | { op: 'update_exam'; summary: string; examId: number; patch: { title?: string; subject?: string; examDate?: IsoDate; color?: string } }
  | { op: 'delete_exam'; summary: string; examId: number }
  | { op: 'set_day'; summary: string; startDate: IsoDate; endDate: IsoDate; dayType?: DayType; maxSlots?: number }
  | { op: 'rename_subject'; summary: string; from: string; to: string }
  | { op: 'add_commitment'; summary: string; commitment: { name: string; minutes: number; weekday: number | null; date: IsoDate | null } }
  | { op: 'delete_commitment'; summary: string; commitmentId: number }
  | { op: 'set_constraints'; summary: string; constraints: EngineConstraints }
  | { op: 'set_rule'; summary: string; action: 'never' | 'avoid' | 'prefer'; condition: string; remark: string }
  | { op: 'remove_rule'; summary: string; ruleId: number }

// ---------- Surface (dynamic UI) ----------

export type SurfaceMode =
  | 'normal_day'
  | 'focus'
  | 'next_step'
  | 'rest_day'
  | 'behind_schedule'
  | 'exam_planning'
  | 'vacation_mode'
  | 'day_complete'

export type WidgetId =
  | 'today_checklist'
  | 'next_step_card'
  | 'reshuffle_picker'
  | 'syllabus_draft'
  | 'calendar_grid'

/** Display-only filter/spotlight applied to the current surface. Never hides data permanently. */
export interface SurfaceScope {
  subject?: string
  examId?: number
  spotlightTaskId?: number
}

export interface SurfacePayload {
  reshuffleOptions?: ReshuffleOption[]
  /** Items the reshuffle options are about (highlighted in checklist / calendar). */
  targetItemIds?: number[]
  syllabusDraft?: SyllabusDraft
}

export type AgentView = 'calendar' | 'exams' | 'notes'

export interface AgentUiAction {
  view?: AgentView
  focusDate?: IsoDate
  subject?: string
  examId?: number
  openTaskId?: number
  openExamWizard?: boolean
}

export interface SurfaceState {
  mode: SurfaceMode
  /** The date the checklist and checklist shows. Defaults to today. */
  focusDate: IsoDate
  bannerMessage: UiText | null
  primaryWidgets: WidgetId[]
  secondaryWidgets: WidgetId[]
  assistantPrompt: UiText | null
  activePayload?: SurfacePayload
  scope?: SurfaceScope
  composed?: { reason: UiText; source: 'agent' | 'rule' | 'human' }
}

export type SurfacePatch = Partial<SurfaceState>

/** Every trigger, from any source, is expressed as one of these events. */
export type SurfaceEvent =
  // App events
  | { source: 'app'; type: 'app_opened' }
  | { source: 'app'; type: 'item_done' | 'item_progress' | 'item_moved' | 'item_added' | 'item_deleted'; itemId: number }
  | { source: 'app'; type: 'day_completed'; date: IsoDate }
  | { source: 'app'; type: 'exam_saved' | 'reshuffle_applied' }
  // Human actions
  | { source: 'human'; type: 'date_selected' | 'day_type_toggled'; date: IsoDate }
  | { source: 'human'; type: 'day_capacity_changed'; date: IsoDate; maxSlots: number }
  | { source: 'human'; type: 'add_exam_clicked' | 'didnt_finish_clicked' | 'draft_dismissed' | 'reshuffle_dismissed' }
  | { source: 'human'; type: 'scope_changed'; scope: SurfaceScope }
  | { source: 'human'; type: 'scope_cleared' | 'layout_reset' | 'focus_clicked' }
  | { source: 'human'; type: 'next_step_clicked'; taskId?: number }
  | { source: 'human'; type: 'next_step_switched'; taskId: number }
  // Agent responses
  | {
      source: 'agent'
      type: 'agent_intent'
      replyText: string
      targetMode?: SurfaceMode
      payload?: SurfacePayload
      focusDate?: IsoDate
      openExamWizard?: boolean
    }

// ---------- API envelope ----------

/** `index` is set by /api/agenda/schedule: position of the change that failed. */
export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: string; index?: number }
