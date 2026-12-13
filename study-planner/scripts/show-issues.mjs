// Developer view of the agent_issues table. Usage:
//   npm run issues
//   npm run issues -- --since 7d --category misunderstood --source levi --limit 100 --full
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
const full = args.includes('--full')
const category = opt('category') ?? null
const source = opt('source') ?? null
const limit = Math.min(Math.max(parseInt(opt('limit') ?? '50', 10) || 50, 1), 1000)
let sinceHours = null
if (opt('since')) {
  const m = /^(\d+)([hdm])$/.exec(opt('since'))
  if (!m) {
    console.error('--since must look like 30m, 24h or 7d')
    process.exit(1)
  }
  sinceHours = Number(m[1]) * { m: 1 / 60, h: 1, d: 24 }[m[2]]
}

const sql = neon(url)
const rows = await sql`
  SELECT to_char(created_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI') AS at, source, category, severity, intent, summary, student_message, levi_reply, prompt_version
  FROM agent_issues
  WHERE (${category}::text IS NULL OR category = ${category})
    AND (${source}::text IS NULL OR source = ${source})
    AND (${sinceHours}::float8 IS NULL OR created_at > NOW() - (${sinceHours}::float8 * INTERVAL '1 hour'))
  ORDER BY created_at DESC, id DESC
  LIMIT ${limit}`

const clip = (v, n) => {
  const s = v == null ? '' : String(v).replace(/\s+/g, ' ')
  return full || s.length <= n ? s : `${s.slice(0, n - 1)}…`
}
if (rows.length === 0) console.log('No agent issues logged' + (category || source || sinceHours ? ' for this filter.' : '.'))
else {
  console.table(
    rows.map((r) => ({
      at_utc: r.at, src: r.source, category: r.category, sev: r.severity, intent: r.intent ?? '',
      summary: clip(r.summary, 120), student: clip(r.student_message, 120), levi: clip(r.levi_reply, 120), prompt: r.prompt_version ?? ''
    }))
  )
}

const counts = await sql`
  SELECT category, COUNT(*)::int AS count FROM agent_issues
  WHERE (${sinceHours}::float8 IS NULL OR created_at > NOW() - (${sinceHours}::float8 * INTERVAL '1 hour'))
  GROUP BY 1 ORDER BY count DESC`
console.log('\nCounts by category' + (opt('since') ? ` (since ${opt('since')})` : ' (all time)') + ':')
if (counts.length === 0) console.log('  (none)')
else console.table(counts)

const top = await sql`
  SELECT summary, COUNT(*)::int AS count FROM agent_issues
  WHERE summary IS NOT NULL AND (${sinceHours}::float8 IS NULL OR created_at > NOW() - (${sinceHours}::float8 * INTERVAL '1 hour'))
  GROUP BY 1 ORDER BY count DESC, summary LIMIT 10`
console.log('\nTop summaries:')
if (top.length === 0) console.log('  (none)')
else console.table(top.map((r) => ({ count: r.count, summary: clip(r.summary, 120) })))
