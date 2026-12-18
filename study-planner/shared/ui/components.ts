import { z } from 'zod'
import { isIsoDate } from '../utils/dates'

/**
 * Closed list of UI components and their typed props contracts (04-components.md).
 * Props are references and options ONLY — never schedule data.
 */

const isoDate = z.string().refine(isIsoDate, { message: 'invalid_date' })
const posInt = z.number().int().positive()
const label = z.string().trim().min(1).max(64)

export const COMPONENT_SCHEMAS = {
  Calendar: z
    .object({
      view: z.enum(['week', 'month']).default('week'),
      from: isoDate.optional(),
      subject: label.optional(),
      examId: posInt.optional(),
      highlightTaskIds: z.array(posInt).max(50).optional()
    })
    .strict(),
  DayChecklist: z
    .object({
      date: isoDate,
      subject: label.optional(),
      examId: posInt.optional()
    })
    .strict(),
  ExamProgressCard: z
    .object({
      examId: posInt
    })
    .strict(),
  ExamManager: z.object({}).strict(),
  AgendaOptions: z
    .object({
      proposalId: z.string().trim().min(1).max(64).optional()
    })
    .strict(),
  TaskBookCard: z
    .object({
      topicId: posInt.optional(),
      taskId: posInt.optional(),
      subject: label.optional(),
      examId: posInt.optional(),
      /** The book's left page: the tasks of the same day / exam / subject beside the note. */
      scope: z.enum(['day', 'exam', 'subject']).optional()
    })
    .strict(),
  RichNoteView: z
    .object({
      topicId: posInt.optional(),
      taskId: posInt.optional()
    })
    .strict()
    .refine((p) => p.topicId != null || p.taskId != null, { message: 'topicId or taskId required' }),
  SpecialDayCard: z
    .object({
      date: isoDate.optional()
    })
    .strict(),
  ProfileCard: z.object({}).strict()
} as const

export const COMPONENT_NAMES = [
  'Calendar',
  'DayChecklist',
  'ExamProgressCard',
  'ExamManager',
  'AgendaOptions',
  'TaskBookCard',
  'RichNoteView',
  'SpecialDayCard',
  'ProfileCard'
] as const

export type ComponentName = (typeof COMPONENT_NAMES)[number]

export type ComponentPropsMap = {
  [K in ComponentName]: z.infer<(typeof COMPONENT_SCHEMAS)[K]>
}

export type ComponentSpec = {
  [K in ComponentName]: { name: K; props: ComponentPropsMap[K] }
}[ComponentName]

export const LAYOUT_KINDS = ['default', 'single', 'side_by_side', 'stacked', 'modal'] as const
export type LayoutKind = (typeof LAYOUT_KINDS)[number]

export const LAYOUT_COUNTS: Record<LayoutKind, number> = {
  default: 0,
  single: 1,
  side_by_side: 2,
  stacked: 2,
  modal: 1
}

export type BannerTone = 'info' | 'warm' | 'warning'

export type ScreenBanner =
  | { text: string; tone?: BannerTone }
  | { key: string; params?: Record<string, string | number>; tone?: BannerTone }

export interface Screen {
  layout: LayoutKind
  components: ComponentSpec[]
  banner?: ScreenBanner
  source: 'rule' | 'human' | 'agent'
}
