import { z } from 'zod'

// Tiny per-instance brute-force brake (serverless instances are short-lived, so this is best effort).
const attempts = new Map<string, { count: number; resetAt: number }>()

export default defineApiHandler(async (event) => {
  const { pin } = await parseBody(event, z.object({ pin: z.string().min(1).max(64) }))
  const { appPin } = serverConfig()
  if (!appPin) return ok({ authenticated: true })

  const key = getRequestIP(event, { xForwardedFor: true }) ?? 'unknown'
  const now = Date.now()
  const entry = attempts.get(key)
  if (entry && entry.resetAt > now && entry.count >= 10) return fail(event, 429, 'too_many_attempts')

  if (!safeEqual(pin, appPin)) {
    attempts.set(key, entry && entry.resetAt > now ? { ...entry, count: entry.count + 1 } : { count: 1, resetAt: now + 60_000 })
    return fail(event, 401, 'bad_pin')
  }
  attempts.delete(key)
  setCookie(event, PIN_COOKIE, makePinCookie(), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: PIN_COOKIE_MAX_AGE,
    path: '/'
  })
  return ok({ authenticated: true })
})
