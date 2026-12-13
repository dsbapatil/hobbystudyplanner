import { PIN_COOKIE, isValidPinCookie } from '../utils/pin'

// Locks /api/** (except the login route) when APP_PIN is set. No APP_PIN = no lock (dev).
export default defineEventHandler((event) => {
  const path = event.path.split('?')[0] ?? ''
  if (!path.startsWith('/api/') || path === '/api/auth/pin') return
  if (!serverConfig().appPin) return
  if (isValidPinCookie(getCookie(event, PIN_COOKIE))) return
  return fail(event, 401, 'pin_required')
})
