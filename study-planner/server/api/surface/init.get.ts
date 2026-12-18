import { z } from 'zod'
import { autoParkMoves } from '#shared/utils/reshuffle'
import { computeStreak } from '#shared/utils/streak'
import { applySurfacePatch, initialSurface, resolveSurface } from '#shared/utils/surface'

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { today } = parseQuery(event, z.object({ today: isoDateSchema }))
  const sql = useDb()
  const [loaded, profile] = await Promise.all([loadSnapshot(profileId, today), loadProfile(profileId)])
  let snapshot = loaded

  // Overdue homework / next-day prep is parked and persisted (owner decision 3).
  const parkIds = autoParkMoves(snapshot).map((m) => m.itemId)
  if (parkIds.length > 0) {
    await sql`UPDATE study_items SET status = 'spillover' WHERE profile_id = ${profileId} AND id = ANY(${parkIds}::int[]) AND status = 'pending'`
    const parked = new Set(parkIds)
    snapshot = { ...snapshot, items: snapshot.items.map((i) => (parked.has(i.id) ? { ...i, status: 'spillover' as const } : i)) }
  }

  const start = initialSurface(today)
  const surface = applySurfacePatch(start, resolveSurface({ source: 'app', type: 'app_opened' }, start, snapshot))
  return ok({ snapshot, surface, streak: computeStreak(snapshot.items, today, snapshot.overrides, snapshot.defaultSlots), profile })
})
