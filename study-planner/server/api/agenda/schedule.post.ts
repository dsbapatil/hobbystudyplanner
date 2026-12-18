import { z } from 'zod'
import { errorStatus } from '#shared/utils/changes'
import { proposedChangeSchema } from '#shared/utils/changes-schema'
import { fingerprint, MAX_SCHEDULE_CHANGES, planSchedule } from '#shared/utils/engine'

const bodySchema = z.object({
  today: isoDateSchema,
  changes: z.array(proposedChangeSchema).min(1).max(MAX_SCHEDULE_CHANGES),
  fingerprint: z.string().min(1).max(64),
  /** The student said yes to breaking rules, for exactly the changes at `overrideIndexes` (from the chosen option). */
  override: z.boolean().optional(),
  overrideIndexes: z.array(z.number().int().min(0)).max(MAX_SCHEDULE_CHANGES).optional()
})

// Applies an option from /api/agenda/propose in one transaction, but only while the agenda is still the one it was
// computed from. Changes outside `overrideIndexes` must obey all planning rules, including the student's own.
export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  const [snapshot, profile] = await Promise.all([loadSnapshot(profileId, b.today), loadProfile(profileId)])
  if (fingerprint(snapshot) !== b.fingerprint) return fail(event, 409, 'agenda_changed')

  const res = planSchedule(b.changes, snapshot, { subjects: profile?.subjects, override: b.override, overrideIndexes: b.overrideIndexes })
  if (!res.ok) return failAt(event, res.error === 'needs_override' ? 409 : errorStatus(res.error), res.error, res.index)

  await applySteps(profileId, res.plan.steps)
  return ok({ applied: b.changes.length })
})
