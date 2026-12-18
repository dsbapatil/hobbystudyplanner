import { z } from 'zod'
import { autoParkMoves } from '#shared/utils/reshuffle'
import { computeStreak } from '#shared/utils/streak'
import { AgendaService } from '../services'
import { ensureDefaultTasks } from '../utils/db'

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { today } = parseQuery(event, z.object({ today: isoDateSchema }))
  const [loaded, profile] = await Promise.all([loadSnapshot(profileId, today), loadProfile(profileId)])
  let snapshot = loaded

  // Top up default homework & vocab tasks through the horizon (idempotent).
  const createdDefaults = await ensureDefaultTasks(profileId, snapshot)
  if (createdDefaults > 0) snapshot = await loadSnapshot(profileId, today)

  // Overdue homework and vocab are parked automatically as spillover.
  const parkIds = autoParkMoves(snapshot).map((m) => m.itemId)
  if (parkIds.length > 0) {
    await AgendaService.parkTasks(profileId, parkIds)
    const parked = new Set(parkIds)
    snapshot = { ...snapshot, items: snapshot.items.map((i) => (parked.has(i.id) ? { ...i, status: 'spillover' as const } : i)) }
  }

  const agentEnabled = Boolean(useRuntimeConfig().public.agentEnabled && serverConfig().geminiApiKey)
  return ok({ snapshot, streak: computeStreak(snapshot.items, today, snapshot.overrides), profile, agentEnabled })
})
