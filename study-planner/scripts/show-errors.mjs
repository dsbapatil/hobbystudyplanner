// Developer view of the app_errors table. Usage:
//   npm run logs
//   npm run logs -- --source ai_copilot --since 24h --limit 100
import { neon } from '@neondatabase/serverless'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}

const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const source = opt('source') ?? null
const limit = Math.min(Math.max(parseInt(opt('limit') ?? '50', 10) || 50, 1), 1000)
const sinceArg = opt('since')
let sinceHours = null
if (sinceArg) {
  const m = /^(\d+)([hdm])$/.exec(sinceArg)
  if (!m) {
    console.error('--since must look like 30m, 24h or 7d')
    process.exit(1)
  }
  sinceHours = (Number(m[1]) * { m: 1 / 60, h: 1, d: 24 }[m[2]])
}

const sql = neon(url)
const rows = await sql`
  SELECT to_char(created_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS') AS at, source, method, route, status, code, profile_id, message, detail
  FROM app_errors
  WHERE (${source}::text IS NULL OR source = ${source})
    AND (${sinceHours}::float8 IS NULL OR created_at > NOW() - (${sinceHours}::float8 * INTERVAL '1 hour'))
  ORDER BY created_at DESC, id DESC
  LIMIT ${limit}`

const clip = (v, n) => {
  const s = v == null ? '' : String(v).replace(/\s+/g, ' ')
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}
if (rows.length === 0) {
  console.log('No errors logged' + (source || sinceArg ? ' for this filter.' : '.'))
} else {
  console.table(
    rows.map((r) => ({
      at_utc: r.at,
      source: r.source,
      req: clip(`${r.method ?? ''} ${r.route ?? ''}`.trim(), 28),
      status: r.status ?? '',
      code: r.code ?? '',
      profile: r.profile_id ?? '',
      message: clip(r.message, 60),
      detail: clip(r.detail ? JSON.stringify(r.detail) : '', 50)
    }))
  )
}

const summary = await sql`
  SELECT source, COALESCE(code, '-') AS code, COUNT(*)::int AS count
  FROM app_errors WHERE created_at > NOW() - INTERVAL '24 hours'
  GROUP BY 1, 2 ORDER BY count DESC, source, code`
console.log('\nLast 24 h by source + code:')
if (summary.length === 0) console.log('  (none)')
else console.table(summary)
