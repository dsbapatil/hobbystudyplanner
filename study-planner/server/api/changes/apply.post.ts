import { errorStatus, planChanges } from '#shared/utils/changes'
import { changesBodySchema } from '#shared/utils/changes-schema'

// Applies a reviewed list of ProposedChange. Every change is validated in order against the snapshot left by the
// previous ones, then everything is written in ONE transaction: any failure applies nothing.
export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, changesBodySchema)
  const [snapshot, profile] = await Promise.all([loadSnapshot(profileId, b.today), loadProfile(profileId)])

  const plan = planChanges(b.changes, snapshot, { subjects: profile?.subjects })
  if (!plan.ok) return failAt(event, errorStatus(plan.error), plan.error, plan.index)

  await useDb().transaction((txn) => plan.steps.flatMap((step) => queriesForStep(txn, profileId, step)))
  return ok({ applied: b.changes.length })
})
