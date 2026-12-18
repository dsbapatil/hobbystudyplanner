import { ApiError } from './api'

/**
 * Checks `pin` against a profile's stored hash with the shared lockout counters
 * (5 consecutive failures -> locked for 5 minutes). Returns normally on success (counters reset);
 * throws ApiError otherwise: pin_locked (429), pin_not_set (403), bad_pin (401, also for unknown profiles).
 */
export async function checkPinAttempt(profileId: number, pin: string): Promise<{ id: number; name: string }> {
  const sql = useDb()
  const rows = await sql`
    SELECT id, name, pin_hash, failed_attempts, (locked_until IS NOT NULL AND locked_until > NOW()) AS locked
    FROM student_profile WHERE id = ${profileId}`
  const row = rows[0]
  if (!row) throw new ApiError(401, 'bad_pin')
  if (row.locked) throw new ApiError(429, 'pin_locked')
  if (!row.pin_hash) throw new ApiError(403, 'pin_not_set')

  if (!verifyPin(pin, row.pin_hash as string)) {
    // The 5th consecutive failure locks the profile and restarts the count for after the lock.
    await sql`
      UPDATE student_profile SET
        failed_attempts = CASE WHEN failed_attempts + 1 >= ${PIN_MAX_ATTEMPTS} THEN 0 ELSE failed_attempts + 1 END,
        locked_until = CASE WHEN failed_attempts + 1 >= ${PIN_MAX_ATTEMPTS}
          THEN NOW() + (${PIN_LOCK_MS / 1000} * INTERVAL '1 second') ELSE locked_until END
      WHERE id = ${profileId}`
    throw new ApiError(401, 'bad_pin')
  }
  await sql`UPDATE student_profile SET failed_attempts = 0, locked_until = NULL WHERE id = ${profileId}`
  return { id: Number(row.id), name: row.name as string }
}

