// Applies server/db/schema.sql. Usage: npm run db:migrate (reads DATABASE_URL from the environment).
import { readFileSync } from 'node:fs'
import { neon } from '@neondatabase/serverless'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}
const sql = neon(url)
const file = new URL('../server/db/schema.sql', import.meta.url)
const statements = readFileSync(file, 'utf8')
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean)

await sql.transaction((txn) => statements.map((s) => txn.query(s)))
console.log(`Applied ${statements.length} statements`)

// Multi-profile upgrade: give the legacy profile (id 1) the old APP_PIN when it is a valid 4-digit PIN.
// The hash format must match server/utils/pin.ts (`saltHex:hashHex`, scrypt, 16-byte salt, 32-byte key).
const { randomBytes, scryptSync } = await import('node:crypto')
const profile = (await sql`SELECT id, pin_hash FROM student_profile WHERE id = 1`)[0]
if (!profile) {
  console.log('No profile 1 yet; create profiles from the login screen.')
} else if (profile.pin_hash) {
  console.log('Profile 1 already has a PIN.')
} else if (/^\d{4}$/.test(process.env.APP_PIN ?? '')) {
  const salt = randomBytes(16)
  const hash = `${salt.toString('hex')}:${scryptSync(process.env.APP_PIN, salt, 32).toString('hex')}`
  await sql`UPDATE student_profile SET pin_hash = ${hash} WHERE id = 1 AND pin_hash IS NULL`
  console.log('Profile 1 PIN set from APP_PIN (APP_PIN is no longer used by the app and can be removed).')
} else {
  console.warn('WARNING: profile 1 has no PIN and APP_PIN is not a 4-digit value; it cannot log in until a PIN is set.')
}
