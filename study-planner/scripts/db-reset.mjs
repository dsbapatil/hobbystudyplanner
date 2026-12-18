// DESTRUCTIVE: drops planner tables and reapplies server/db/schema.sql.
// Usage:
//   npm run db:reset                    (wipes all tables, including every profile and its PIN)
//   npm run db:reset -- --keep-profile  (wipes schedule/exam tables, keeps student_profile = all profiles + PINs)
import { readFileSync } from 'node:fs'
import { neon } from '@neondatabase/serverless'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}

const keepProfile = process.argv.includes('--keep-profile')
const dropTables = keepProfile
  ? ['exam_topics', 'study_items', 'topics', 'exams', 'calendar_days', 'commitments']
  : ['exam_topics', 'study_items', 'topics', 'exams', 'calendar_days', 'commitments', 'agenda_rules', 'student_memories', 'student_profile']

const sql = neon(url)
const schemaFile = new URL('../server/db/schema.sql', import.meta.url)
const schemaStatements = readFileSync(schemaFile, 'utf8')
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean)

const statements = [
  ...dropTables.map((t) => `DROP TABLE IF EXISTS ${t} CASCADE`),
  ...schemaStatements,
]

await sql.transaction((txn) => statements.map((s) => txn.query(s)))
console.log(
  `Reset database (dropped: ${dropTables.join(', ')}; applied ${schemaStatements.length} schema statements)`
)
