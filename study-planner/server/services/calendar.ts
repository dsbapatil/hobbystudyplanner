import type { CalendarDayOverride, Commitment, IsoDate, StudentSettings } from '#shared/types/planner'
import { addDays } from '#shared/utils/dates'
import { resolveSettings } from '#shared/utils/workload'
import { loadSnapshot } from '../utils/db'
import { saveDirect } from './direct'
import type { ServiceResult } from './student'

export interface StandingSetup {
  rules: Array<{ id: number; action: 'never' | 'avoid' | 'prefer'; condition: string; remark: string }>
  commitments: Commitment[]
  dayOverrides: CalendarDayOverride[]
  vocabLanguages: string[]
  settings: Required<StudentSettings>
}

/** Returns the student's standing setup (rules, commitments, next 60 days of overrides, vocab languages, settings). */
export async function getSetup(profileId: number, today: IsoDate): Promise<ServiceResult<StandingSetup>> {
  const snapshot = await loadSnapshot(profileId, today)
  const horizon = addDays(today, 60)
  return {
    ok: true,
    data: {
      rules: snapshot.rules ?? [],
      commitments: snapshot.commitments ?? [],
      dayOverrides: snapshot.overrides.filter((o) => o.date >= today && o.date <= horizon),
      vocabLanguages: snapshot.vocabLanguages ?? [],
      settings: resolveSettings(snapshot.settings)
    }
  }
}

// These never push a task off its day, so they are saved directly. A day type, session or new commitment goes through the engine.
export const setDayRemark = (profileId: number, today: IsoDate, startDate: IsoDate, endDate: IsoDate, remark: string) =>
  saveDirect(profileId, today, [{ op: 'set_day', startDate, endDate, remark }])
export const removeCommitment = (profileId: number, today: IsoDate, commitmentId: number) =>
  saveDirect(profileId, today, [{ op: 'delete_commitment', commitmentId }])
export const removeRule = (profileId: number, today: IsoDate, ruleId: number) =>
  saveDirect(profileId, today, [{ op: 'remove_rule', ruleId }])
