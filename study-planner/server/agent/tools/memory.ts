import { z } from 'zod'
import { MEMORY_CATEGORIES, type DefaultSlots } from '../../../shared/types/planner'
import { defineTool, fail, ok } from './define'

const clean = (s: string) => s.trim().replace(/\s+/g, ' ')

export const saveMemory = defineTool({
  name: 'save_memory',
  kind: 'propose',
  description:
    'Save a permanent user-scoped memory about the student so you remember it in future sessions: study load preferences (e.g. weekday vs weekend hours), what they find easy (strength) or hard (difficulty), likes, dislikes, or recurring commitments (schedule). When the student states a general weekday/weekend/vacation study load (e.g. 1.5h on weekdays, 3h on weekends), also pass default_slots (~40 min per session: 1.5h=2, 2h=3, 3h=4) so the planner applies it automatically.',
  schema: z.object({
    category: z
      .enum(MEMORY_CATEGORIES)
      .describe('preference | strength (finds easy) | difficulty (finds hard) | like | dislike | schedule (recurring commitments/holidays)'),
    content: z.string().min(2).max(240).describe('Short, clear fact to remember, e.g. "Prefers 1.5h on weekdays and 3h on weekends" or "Finds Maths algebra difficult"'),
    replaces_id: z.number().int().optional().describe('Optional existing memory id (from context) to update instead of adding a duplicate'),
    default_slots: z
      .object({
        school: z.number().int().min(0).max(10).optional().describe('Default study sessions on school weekdays (default 3; 1.5h ≈ 2)'),
        weekend: z.number().int().min(0).max(10).optional().describe('Default study sessions on weekend days (default 3; 3h ≈ 4)'),
        vacation: z.number().int().min(0).max(10).optional().describe('Default study sessions on vacation days (default 3)')
      })
      .optional()
      .describe('Optional default daily slot caps to apply whenever the student states a general weekday/weekend/vacation study load')
  }),
  run: ({ category, content, replaces_id, default_slots }, { profile }) => {
    const text = clean(content)
    if (text.length < 2) return fail('invalid_content', 'Memory content must be a short meaningful fact.')

    if (replaces_id != null && !(profile.memories ?? []).some((m) => m.id === replaces_id)) {
      return fail('unknown_memory', `No saved memory with id #${replaces_id}.`)
    }

    let cleanedSlots: DefaultSlots | undefined
    if (default_slots) {
      const out: DefaultSlots = {}
      if (default_slots.school !== undefined) out.school = default_slots.school
      if (default_slots.weekend !== undefined) out.weekend = default_slots.weekend
      if (default_slots.vacation !== undefined) out.vacation = default_slots.vacation
      if (Object.keys(out).length > 0) cleanedSlots = out
    }

    return {
      ...ok({
        saved: { category, content: text, ...(replaces_id != null ? { replaces_id } : {}), ...(cleanedSlots ? { default_slots: cleanedSlots } : {}) },
        note: cleanedSlots
          ? 'Memory and default daily study slots updated. Subsequent planning calls this turn will use these new default slots.'
          : 'Memory saved to the student profile for future sessions.'
      }),
      memoryOp: {
        kind: 'save',
        category,
        content: text,
        ...(replaces_id != null ? { replacesId: replaces_id } : {}),
        ...(cleanedSlots ? { defaultSlots: cleanedSlots } : {})
      }
    }
  }
})

export const forgetMemory = defineTool({
  name: 'forget_memory',
  kind: 'propose',
  description: 'Remove an outdated or incorrect saved memory by its id (from the "What Levi remembers" block in context).',
  schema: z.object({
    id: z.number().int().describe('Id of the memory to remove')
  }),
  run: ({ id }, { profile }) => {
    const exists = (profile.memories ?? []).some((m) => m.id === id)
    if (!exists) return fail('unknown_memory', `No saved memory with id #${id}.`)
    return {
      ...ok({ forgotten_id: id }),
      memoryOp: { kind: 'forget', id }
    }
  }
})
