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
