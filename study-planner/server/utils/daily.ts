// Things that happen once a day. Vercel has no clock for us, so the first request of a new day does them:
// one row per job in app_config, and one statement decides which request gets it.

/** Today in the Netherlands, wherever the server runs. */
export function dutchDay(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' }).format(now)
}

/** The job's saved state when this request is the first one today; null when today is already taken. */
export async function claimDay<T extends object>(key: string, day: string): Promise<T | null> {
  const rows = await useDb()`
    INSERT INTO app_config (key, value) VALUES (${key}, jsonb_build_object('day', ${day}::text))
    ON CONFLICT (key) DO UPDATE SET value = app_config.value || jsonb_build_object('day', ${day}::text)
      WHERE COALESCE(app_config.value->>'day', '') < ${day}::text
    RETURNING value`
  return (rows[0]?.value as T | undefined) ?? null
}

/** Adds these fields to the job's saved state. */
export async function saveDaily(key: string, fields: Record<string, unknown>): Promise<void> {
  await useDb()`UPDATE app_config SET value = value || ${JSON.stringify(fields)}::jsonb WHERE key = ${key}`
}
