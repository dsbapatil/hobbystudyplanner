import { AGENT_MODEL } from '../agent/config'
import { createLlm } from '../agent/llm'
import { aiBlock, costOf, DEFAULT_LIMITS, meter, noUsage, type AiBlock, type AiLimits, type Usage, type UsageRow } from '../agent/usage'
import type { LlmClient } from '../harness'
import { useDb } from './db'
import { errorText, logError } from './error-log'

// One row in ai_usage per question or button press. The limits are ours; Google's own spending cap is the hard stop,
// so when the table can't be read or written, the AI keeps working.

const KEY = 'ai_limits'
export type AiFeature = 'chat' | 'checkin' | 'note_buttons' | 'revision_summary' | 'daily_review'

/** Runs `work` with a counted Gemini client and saves what it used, also when it fails. */
export async function withUsage<T>(
  by: { apiKey: string; feature: AiFeature; profileId?: number; maxRetries?: number },
  work: (client: LlmClient) => Promise<T>
): Promise<T> {
  const used = noUsage()
  try {
    return await work(meter(createLlm(by.apiKey, by.maxRetries), used))
  } finally {
    if (used.requests) await saveUsage(by.feature, by.profileId ?? null, used)
  }
}

async function saveUsage(feature: AiFeature, profileId: number | null, u: Usage): Promise<void> {
  try {
    await useDb()`INSERT INTO ai_usage (feature, profile_id, model, requests, failed, input_tokens, cached_tokens, output_tokens, cost)
      VALUES (${feature}, ${profileId}, ${AGENT_MODEL}, ${u.requests}, ${u.failed}, ${u.inputTokens}, ${u.cachedTokens}, ${u.outputTokens}, ${costOf(AGENT_MODEL, u)})`
  } catch (err) {
    await logError({ source: 'ai_usage', code: 'usage_not_saved', message: errorText(err), detail: { feature }, profileId })
  }
}

export async function loadLimits(): Promise<AiLimits> {
  const rows = await useDb()`SELECT value FROM app_config WHERE key = ${KEY}`
  return { ...DEFAULT_LIMITS, ...(rows[0]?.value as Partial<AiLimits> | undefined) }
}

export async function saveLimits(limits: AiLimits): Promise<void> {
  await useDb()`INSERT INTO app_config (key, value) VALUES (${KEY}, ${JSON.stringify(limits)}::jsonb)
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
}

/** May this student use the AI now? `overBudget` also stops the things nobody asked for (check-in, daily review). */
export async function checkAiLimits(profileId: number | null): Promise<{ block: AiBlock | null; overBudget: boolean }> {
  try {
    const [limits, rows] = await Promise.all([
      loadLimits(),
      useDb()`
        SELECT COALESCE(SUM(cost), 0)::float8 AS "monthCost",
          COUNT(*) FILTER (WHERE profile_id = ${profileId}::int AND feature <> 'checkin'
            AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'Europe/Amsterdam') AT TIME ZONE 'Europe/Amsterdam')::int AS today,
          COUNT(*) FILTER (WHERE profile_id = ${profileId}::int AND created_at > NOW() - INTERVAL '1 minute')::int AS "lastMinute"
        FROM ai_usage
        WHERE created_at >= date_trunc('month', NOW() AT TIME ZONE 'Europe/Amsterdam') AT TIME ZONE 'Europe/Amsterdam'`
    ])
    const used = rows[0] as { monthCost: number; today: number; lastMinute: number }
    return { block: aiBlock(limits, used), overBudget: used.monthCost >= limits.monthlyBudget }
  } catch (err) {
    await logError({ source: 'ai_usage', code: 'limits_not_checked', message: errorText(err), profileId })
    return { block: null, overBudget: false }
  }
}

/** Per day, feature and student, for this month and at least 30 days. Null when the table is not there yet. */
export async function loadUsageRows(): Promise<UsageRow[] | null> {
  try {
    return (await useDb()`
      SELECT (u.created_at AT TIME ZONE 'Europe/Amsterdam')::date::text AS day, u.feature,
        CASE WHEN u.profile_id IS NULL THEN NULL ELSE COALESCE(p.name, 'Deleted profile ' || u.profile_id) END AS student,
        COUNT(*)::int AS actions, SUM(u.requests)::int AS requests, SUM(u.failed)::int AS failed,
        SUM(u.input_tokens)::float8 AS "inputTokens", SUM(u.cached_tokens)::float8 AS "cachedTokens",
        SUM(u.output_tokens)::float8 AS "outputTokens", SUM(u.cost)::float8 AS cost
      FROM ai_usage u LEFT JOIN student_profile p ON p.id = u.profile_id
      WHERE u.created_at > NOW() - INTERVAL '32 days'
      GROUP BY 1, 2, 3`) as UsageRow[]
  } catch (err) {
    if ((err as { code?: string }).code === '42P01') return null
    throw err
  }
}
