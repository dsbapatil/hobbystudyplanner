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
 * homework      = fixed to its day (never moved or reshuffled); school days and weekends (not vacation)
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
}

/** Everything the deterministic rules need to reason about the schedule. */
export interface ScheduleSnapshot {
  today: IsoDate
  overrides: CalendarDayOverride[]
  exams: Exam[]
  items: StudyItem[]
}

/** Computed view of a single day. */
export interface DayInfo {
  date: IsoDate
  dayType: DayType
  maxSlots: number
  used: number
  free: number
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
}

export interface SyllabusDraft {
  subject: string
  title: string
  examDate: IsoDate
  items: DraftStudyItem[]
}

// ---------- Surface (dynamic UI) ----------

export type SurfaceMode =
  | 'normal_day'
  | 'behind_schedule'
  | 'exam_planning'
  | 'vacation_mode'
  | 'day_complete'

export type WidgetId =
  | 'capacity_bar'
  | 'today_checklist'
  | 'reshuffle_picker'
  | 'syllabus_draft'
  | 'calendar_grid'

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
  openTaskId?: number
  openExamWizard?: boolean
}

export interface SurfaceState {
  mode: SurfaceMode
  /** The date the checklist and capacity bar show. Defaults to today. */
  focusDate: IsoDate
  bannerMessage: UiText | null
  primaryWidgets: WidgetId[]
  secondaryWidgets: WidgetId[]
  assistantPrompt: UiText | null
  activePayload?: SurfacePayload
}

export type SurfacePatch = Partial<SurfaceState>

/** Every trigger, from any source, is expressed as one of these events. */
export type SurfaceEvent =
  // App events
  | { source: 'app'; type: 'app_opened' }
  | { source: 'app'; type: 'item_done' | 'item_moved' | 'item_added' | 'item_deleted'; itemId: number }
  | { source: 'app'; type: 'day_full'; date: IsoDate }
  | { source: 'app'; type: 'day_completed'; date: IsoDate }
  | { source: 'app'; type: 'exam_saved' | 'reshuffle_applied' }
  // Human actions
  | { source: 'human'; type: 'date_selected' | 'day_type_toggled'; date: IsoDate }
  | { source: 'human'; type: 'add_exam_clicked' | 'didnt_finish_clicked' | 'draft_dismissed' | 'reshuffle_dismissed' }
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

export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: string }
