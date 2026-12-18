import { ApiError } from './api'
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { H3Event } from 'h3'

export const PIN_COOKIE = 'sp_auth'
export const PIN_COOKIE_MAX_AGE = 60 * 60 * 24 * 90

const signature = (profileId: number, secret: string): string =>
  createHmac('sha256', secret || 'study-planner').update(`profile:${profileId}`).digest('hex')

/** Cookie value `<profileId>.<hmacHex>`. Pure: the secret is passed in. */
export function makeSessionToken(profileId: number, secret: string): string {
  return `${profileId}.${signature(profileId, secret)}`
}

/** Returns the profile id when the token is intact, else null. */
export function verifySessionToken(token: string | undefined | null, secret: string): number | null {
  if (!token) return null
  const m = /^(\d{1,9})\.([0-9a-f]{64})$/.exec(token)
  if (!m) return null
  const id = Number(m[1])
  if (!Number.isSafeInteger(id) || id <= 0) return null
  const expected = Buffer.from(signature(id, secret), 'hex')
  const given = Buffer.from(m[2]!, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected) ? id : null
}

function secret(): string {
  const { sessionSecret, databaseUrl } = serverConfig()
  return sessionSecret || databaseUrl
}

export function setSessionCookie(event: H3Event, profileId: number): void {
  setCookie(event, PIN_COOKIE, makeSessionToken(profileId, secret()), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: PIN_COOKIE_MAX_AGE,
    path: '/'
  })
}

export function clearSessionCookie(event: H3Event): void {
  deleteCookie(event, PIN_COOKIE, { path: '/' })
}

export function readSessionProfileId(event: H3Event): number | null {
  return verifySessionToken(getCookie(event, PIN_COOKIE), secret())
}

/** The authenticated profile of this request (set by server/middleware/pin.ts). Throws 401 pin_required otherwise. */
export function requireProfileId(event: H3Event): number {
  const id = (event.context as { profileId?: unknown }).profileId
  if (typeof id !== 'number') throw new ApiError(401, 'pin_required')
  return id
}
