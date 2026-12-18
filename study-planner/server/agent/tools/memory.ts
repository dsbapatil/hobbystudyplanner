import { z } from 'zod'
import { MEMORY_CATEGORIES } from '../../../shared/types/planner'
import { defineTool, fail, ok } from './define'

const clean = (s: string) => s.trim().replace(/\s+/g, ' ')

export const saveMemory = defineTool({
  name: 'save_memory',
  kind: 'propose',
  description:
    'Save a permanent user-scoped memory about the student so you remember it in future sessions: study load preferences (e.g. weekday vs weekend hours), what they find easy (strength) or hard (difficulty), likes or dislikes. Activities like swimming or a playdate are NOT memories: propose them with propose_changes add_commitment, otherwise the planner cannot see them. How much they can study per day is not a memory either: propose it with propose_changes set_constraints.',
  schema: z.object({
    category: z
      .enum(MEMORY_CATEGORIES)
      .describe('preference | strength (finds easy) | difficulty (finds hard) | like | dislike | schedule (other lasting facts about their week)'),
    content: z.string().min(2).max(240).describe('Short, clear fact to remember, e.g. "Prefers 1.5h on weekdays and 3h on weekends" or "Finds Maths algebra difficult"'),
    replaces_id: z.number().int().optional().describe('Optional existing memory id (from context) to update instead of adding a duplicate')
  }),
  run: ({ category, content, replaces_id }, { profile }) => {
    const text = clean(content)
    if (text.length < 2) return fail('invalid_content', 'Memory content must be a short meaningful fact.')

    if (replaces_id != null && !(profile.memories ?? []).some((m) => m.id === replaces_id)) {
      return fail('unknown_memory', `No saved memory with id #${replaces_id}.`)
    }

    return {
      ...ok({
        saved: { category, content: text, ...(replaces_id != null ? { replaces_id } : {}) },
        note: 'Memory saved to the student profile for future sessions.'
      }),
      memoryOp: {
        kind: 'save',
        category,
        content: text,
        ...(replaces_id != null ? { replacesId: replaces_id } : {})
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
