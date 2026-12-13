import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

// Pure helpers (no Nuxt auto-imports) so they can be unit tested and mirrored by scripts/db-migrate.mjs.
// Stored format: `saltHex:hashHex` (scrypt, 16-byte salt, 32-byte key).

export const PIN_REGEX = /^\d{4}$/
export const PIN_MAX_ATTEMPTS = 5
export const PIN_LOCK_MS = 5 * 60 * 1000

const KEY_LEN = 32

export function isValidPinFormat(pin: unknown): pin is string {
  return typeof pin === 'string' && PIN_REGEX.test(pin)
}

export function hashPin(pin: string): string {
  const salt = randomBytes(16)
  return `${salt.toString('hex')}:${scryptSync(pin, salt, KEY_LEN).toString('hex')}`
}

export function verifyPin(pin: string, stored: string | null | undefined): boolean {
  if (!stored) return false
  const [saltHex, hashHex] = stored.split(':')
  if (!saltHex || !hashHex || !/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(hashHex)) return false
  const expected = Buffer.from(hashHex, 'hex')
  if (expected.length !== KEY_LEN) return false
  const actual = scryptSync(pin, Buffer.from(saltHex, 'hex'), KEY_LEN)
  return timingSafeEqual(actual, expected)
}
