import { createHmac, timingSafeEqual } from 'node:crypto'

export const PIN_COOKIE = 'sp_auth'
export const PIN_COOKIE_MAX_AGE = 60 * 60 * 24 * 90

// Cookie value = HMAC-SHA256(key = secret, msg = pin). Changing the PIN or the secret invalidates old cookies.
function cookieValueFor(pin: string): string {
  const { sessionSecret, databaseUrl } = serverConfig()
  return createHmac('sha256', sessionSecret || databaseUrl || 'study-planner').update(`pin:${pin}`).digest('hex')
}

export function safeEqual(a: string, b: string): boolean {
  const ha = createHmac('sha256', 'cmp').update(a).digest()
  const hb = createHmac('sha256', 'cmp').update(b).digest()
  return timingSafeEqual(ha, hb)
}

export function makePinCookie(): string {
  return cookieValueFor(serverConfig().appPin)
}

export function isValidPinCookie(value: string | undefined): boolean {
  const { appPin } = serverConfig()
  return !!appPin && !!value && safeEqual(value, cookieValueFor(appPin))
}
