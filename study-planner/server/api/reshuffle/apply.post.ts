import { z } from 'zod'
import { validateMoves } from '#shared/utils/reshuffle'

const bodySchema = z.object({
  today: isoDateSchema,
  moves: z
    .array(
      z.object({
        itemId: z.number().int().positive(),
        newDate: isoDateSchema.optional(),
        newStatus: z.enum(['pending', 'done', 'spillover'])
      })
    )
    .min(1)
    .max(200)
    .refine((m) => new Set(m.map((x) => x.itemId)).size === m.length, { message: 'duplicate_item' })
})

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  const snapshot = await loadSnapshot(profileId, b.today)
  const { invalid } = validateMoves(b.moves, snapshot)
  if (invalid.length > 0) return fail(event, 409, 'conflict', invalid)

  // Single UPDATE ... FROM unnest = atomic. A null date keeps the current date.
  const rows = await useDb()`
    UPDATE study_items s SET scheduled_date = COALESCE(m.d, s.scheduled_date), status = m.st
    FROM unnest(${b.moves.map((m) => m.itemId)}::int[], ${b.moves.map((m) => m.newDate ?? null)}::date[], ${b.moves.map((m) => m.newStatus)}::text[]) AS m(id, d, st)
    WHERE s.id = m.id AND s.profile_id = ${profileId} RETURNING s.id`
  return ok({ updatedCount: rows.length })
})
