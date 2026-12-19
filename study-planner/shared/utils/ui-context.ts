import { z } from 'zod'
import { COMPONENT_NAMES } from '../ui/components'
import { isIsoDate } from './dates'

/**
 * What the student is looking at when they ask Levi something: ids (Levi looks the rest up) plus what they typed
 * but did not save, because that exists nowhere else. Sent next to the chat message, never inside it.
 */

export const UI_PAGES = ['home', 'calendar', 'exams', 'notes', 'profile'] as const
export type UiPage = (typeof UI_PAGES)[number]

export const UI_WIDGETS = [...COMPONENT_NAMES, 'UpcomingCard', 'DailyCheckinCard'] as const
export type UiWidget = (typeof UI_WIDGETS)[number]

export const MAX_UI_WIDGETS = 8
export const MAX_UI_FIELDS = 24
export const MAX_FIELD_LABEL = 80
export const MAX_FIELD_VALUE = 2_000

const isoDate = z.string().refine(isIsoDate, { message: 'invalid_date' })
const id = z.number().int().positive()

const refsSchema = z.object({
  date: isoDate.optional(),
  /** First and last day a calendar shows. */
  from: isoDate.optional(),
  to: isoDate.optional(),
  examId: id.optional(),
  taskId: id.optional(),
  topicId: id.optional(),
  subject: z.string().max(64).optional()
})
export type UiRefs = z.infer<typeof refsSchema>

const fieldSchema = z.object({
  label: z.string().max(MAX_FIELD_LABEL),
  value: z.string().max(MAX_FIELD_VALUE),
  /** The field the student was last in. */
  focused: z.boolean().optional()
})
export type UiField = z.infer<typeof fieldSchema>

export const uiContextSchema = z.object({
  page: z.enum(UI_PAGES),
  widgets: z.array(z.object({ name: z.enum(UI_WIDGETS), refs: refsSchema })).max(MAX_UI_WIDGETS),
  /** The widget the student touched last, with the ids of the row or note they touched in it. */
  focus: z.object({ widget: z.enum(UI_WIDGETS), refs: refsSchema }).optional(),
  /** The form the student was last in, as it is on screen now. Left out when everything in it is saved. */
  form: z.object({ widget: z.enum(UI_WIDGETS).optional(), refs: refsSchema, fields: z.array(fieldSchema).max(MAX_UI_FIELDS) }).optional()
})
export type UiContext = z.infer<typeof uiContextSchema>

/** A broken UI context must never block the question itself: it is dropped. */
export function parseUiContext(raw: unknown): UiContext | undefined {
  if (raw == null) return undefined
  const parsed = uiContextSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  console.warn('[copilot] ui context dropped:', parsed.error.issues.map((i) => `${i.path.join('.')} ${i.code}`).slice(0, 3).join(', '))
  return undefined
}
