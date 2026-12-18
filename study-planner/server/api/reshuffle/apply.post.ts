import { z } from 'zod'
import { checkReshuffleRules } from '#shared/utils/hand-edit'
import { validateMoves } from '#shared/utils/reshuffle'

const bodySchema = z.object({
  today: isoDateSchema,
  /** The student saw that this breaks one of their own rules and said "do it anyway". */
  override: z.boolean().optional(),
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
  const rules = checkReshuffleRules(b.moves, snapshot)
  if (rules.itemIds.length > 0 && !b.override) return fail(event, 409, 'needs_override')

  // Single UPDATE ... FROM unnest = atomic. A null date keeps the current date. Overridden items are pinned.
  const pin = new Set(rules.itemIds)
  const rows = await useDb()`
    UPDATE study_items s SET scheduled_date = COALESCE(m.d, s.scheduled_date), status = m.st, pinned = s.pinned OR m.pin
    FROM unnest(${b.moves.map((m) => m.itemId)}::int[], ${b.moves.map((m) => m.newDate ?? null)}::date[], ${b.moves.map((m) => m.newStatus)}::text[], ${b.moves.map((m) => pin.has(m.itemId))}::boolean[]) AS m(id, d, st, pin)
    WHERE s.id = m.id AND s.profile_id = ${profileId} RETURNING s.id`
  return ok({ updatedCount: rows.length })
})
