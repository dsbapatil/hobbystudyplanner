import type { IsoDate, ProposedChange } from '#shared/types/planner'
import { fingerprint, planSchedule, propose, type ProposeParams, type ProposeResult } from '#shared/utils/engine'
import { ensureDefaultTasks, loadProfile, loadSnapshot } from '../utils/db'
import { applySteps } from '../utils/mutations'
import type { ServiceResult } from './student'

export async function proposeAgenda(
  profileId: number,
  today: IsoDate,
  changes: ProposedChange[],
  params: ProposeParams = {}
): Promise<ServiceResult<ProposeResult & { fingerprint: string }>> {
  const [snapshot, profile] = await Promise.all([loadSnapshot(profileId, today), loadProfile(profileId)])
  const result = propose(changes, snapshot, params, { subjects: profile?.subjects, locale: profile?.locale ?? 'en' })
  return { ok: true, data: { ...result, fingerprint: fingerprint(snapshot) } }
}

export async function scheduleAgenda(
  profileId: number,
  today: IsoDate,
  changes: ProposedChange[],
  expectedFingerprint: string,
  direct = false
): Promise<ServiceResult<{ applied: number }>> {
  const [snapshot, profile] = await Promise.all([loadSnapshot(profileId, today), loadProfile(profileId)])
  if (fingerprint(snapshot) !== expectedFingerprint) return { ok: false, error: 'agenda_changed' }

  const res = planSchedule(changes, snapshot, { subjects: profile?.subjects, locale: profile?.locale, direct })
  if (!res.ok) return { ok: false, error: res.error, index: res.index }

  await applySteps(profileId, res.plan.steps)
  if (res.plan.steps.some((s) => s.kind === 'set_day' || s.kind === 'insert_exam' || s.kind === 'update_exam' || s.kind === 'set_constraints')) {
    const refreshed = await loadSnapshot(profileId, today)
    await ensureDefaultTasks(profileId, refreshed)
  }
  return { ok: true, data: { applied: changes.length } }
}

