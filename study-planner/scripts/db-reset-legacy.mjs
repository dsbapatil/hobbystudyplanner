// DESTRUCTIVE: drops the old tables listed in server/db/reset-legacy.sql. Usage: npm run db:reset-legacy
import { readFileSync } from 'node:fs'
import { neon } from '@neondatabase/serverless'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}
const sql = neon(url)
const statements = readFileSync(new URL('../server/db/reset-legacy.sql', import.meta.url), 'utf8')
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean)
await sql.transaction((txn) => statements.map((s) => txn.query(s)))
console.log(`Dropped legacy tables (${statements.length} statements)`)
