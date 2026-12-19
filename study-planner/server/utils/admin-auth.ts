import { createHmac, timingSafeEqual } from 'node:crypto'
import type { H3Event } from 'h3'
import type { ApiResponse } from '#shared/types/planner'
import { ApiError, defineApiHandler } from './api'
import { PIN_LOCK_MS, PIN_MAX_ATTEMPTS } from './pin'

// The admin is not a student profile: it has its own PIN (ADMIN_PIN), cookie and lockout.

export const ADMIN_COOKIE = 'sp_admin'
export const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000

const hmac = (text: string, secret: string) => createHmac('sha256', secret).update(text).digest()

/** Cookie value `<expiresAtMs>.<hmacHex>`. The PIN is part of the signed text, so a new PIN ends old sessions. */
export function makeAdminToken(expiresAt: number, pin: string, secret: string): string {
  return `${expiresAt}.${hmac(`admin:${expiresAt}:${pin}`, secret).toString('hex')}`
}

/** Always false without a configured PIN or secret. */
export function verifyAdminToken(token: string | undefined | null, pin: string, secret: string, now = Date.now()): boolean {
  if (!pin || !secret) return false
  const m = /^(\d{1,15})\.([0-9a-f]{64})$/.exec(token ?? '')
  if (!m || Number(m[1]) <= now) return false
  return timingSafeEqual(Buffer.from(m[2]!, 'hex'), hmac(`admin:${m[1]}:${pin}`, secret))
}

/** Constant-time, whatever the lengths. An empty configured PIN matches nothing. */
export function adminPinMatches(given: string, pin: string, secret: string): boolean {
  return Boolean(pin && secret) && timingSafeEqual(hmac(given, secret), hmac(pin, secret))
}

function settings() {
  const { adminPin, sessionSecret, databaseUrl } = serverConfig()
  return { pin: adminPin, secret: sessionSecret || databaseUrl }
}

/**
 * Throws admin_not_configured, pin_locked or bad_pin. The try is counted before the PIN is checked, in one
 * statement, so many tries at once can't get past the limit (5 wrong tries -> locked for 5 minutes).
 */
export async function loginAdmin(event: H3Event, given: string): Promise<void> {
  const { pin, secret } = settings()
  if (!pin || !secret) throw new ApiError(403, 'admin_not_configured')
  const sql = useDb()
  const now = Date.now()
  const counted = await sql`
    INSERT INTO app_config (key, value) VALUES ('admin_login', '{"failed": 1, "lockedUntil": 0}'::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = CASE
      WHEN (app_config.value->>'failed')::int + 1 >= ${PIN_MAX_ATTEMPTS}::int
        THEN jsonb_build_object('failed', 0, 'lockedUntil', ${now + PIN_LOCK_MS}::bigint)
      ELSE jsonb_build_object('failed', (app_config.value->>'failed')::int + 1, 'lockedUntil', 0) END
    WHERE (app_config.value->>'lockedUntil')::bigint <= ${now}::bigint
    RETURNING key`
  if (counted.length === 0) throw new ApiError(429, 'pin_locked')
  if (!adminPinMatches(given, pin, secret)) throw new ApiError(401, 'bad_pin')
  await sql`DELETE FROM app_config WHERE key = 'admin_login'`

  setCookie(event, ADMIN_COOKIE, makeAdminToken(now + ADMIN_SESSION_MS, pin, secret), {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: ADMIN_SESSION_MS / 1000,
    path: '/'
  })
}

export function logoutAdmin(event: H3Event): void {
  deleteCookie(event, ADMIN_COOKIE, { path: '/' })
}

/** Use for every /api/admin route except login and logout: answers 401 admin_required without an admin session. */
export function defineAdminHandler<T>(handler: (event: H3Event) => Promise<ApiResponse<T>> | ApiResponse<T>) {
  return defineApiHandler<T>((event) => {
    const { pin, secret } = settings()
    if (!verifyAdminToken(getCookie(event, ADMIN_COOKIE), pin, secret)) throw new ApiError(401, 'admin_required')
    return handler(event)
  })
}
