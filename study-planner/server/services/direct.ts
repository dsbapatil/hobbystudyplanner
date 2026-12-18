import type { IsoDate, ProposedChange } from '#shared/types/planner'
import { planChanges } from '#shared/utils/changes'
import { MAX_SCHEDULE_CHANGES } from '#shared/utils/engine'
import { loadProfile, loadSnapshot } from '../utils/db'
import { applySteps } from '../utils/mutations'
import type { ServiceResult } from './student'

type WithoutSummary<T> = T extends unknown ? Omit<T, 'summary'> : never
export type DirectChange = WithoutSummary<ProposedChange>

/** Saves plain edits in one transaction: hard rules only, the scheduling engine is not involved (02-services.md). */
export async function saveDirect(profileId: number, today: IsoDate, changes: DirectChange[]): Promise<ServiceResult<{ applied: number }>> {
  const [snapshot, profile] = await Promise.all([loadSnapshot(profileId, today), loadProfile(profileId)])
  const withSummary = changes.map((c) => ({ ...c, summary: '' }) as ProposedChange)
  const plan = planChanges(withSummary, snapshot, { subjects: profile?.subjects, locale: profile?.locale, maxChanges: MAX_SCHEDULE_CHANGES })
  if (!plan.ok) return { ok: false, error: plan.error, index: plan.index }
  await applySteps(profileId, plan.steps)
  return { ok: true, data: { applied: changes.length } }
}
