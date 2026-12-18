// Full logging of the agent (thinking, tool calls, tool results) on or off. Takes effect on the next message.
//   npm run agent:debug            show whether it is on
//   npm run agent:debug -- on
//   npm run agent:debug -- off
//   npm run agent:debug -- show    print the log of the most recent message
import { neon } from '@neondatabase/serverless'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}
const sql = neon(url)
const command = process.argv[2]

if (command === 'on' || command === 'off') {
  const value = JSON.stringify(command === 'on')
  await sql`INSERT INTO app_config (key, value) VALUES ('agent_debug', ${value}::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
  console.log(`Agent debug logging is ${command}.`)
} else if (command === 'show') {
  const [last] = await sql`SELECT session_id, turn_index FROM agent_debug_logs ORDER BY id DESC LIMIT 1`
  if (!last) {
    console.log('No debug logs yet. Turn it on with: npm run agent:debug -- on')
  } else {
    const rows = await sql`SELECT step, kind, data FROM agent_debug_logs
                           WHERE session_id = ${last.session_id} AND turn_index = ${last.turn_index} ORDER BY id`
    console.log(`session ${last.session_id}, turn ${last.turn_index}`)
    for (const r of rows) console.log(`\n----- step ${r.step}: ${r.kind}\n${JSON.stringify(r.data, null, 2)}`)
  }
} else {
  const [row] = await sql`SELECT value FROM app_config WHERE key = 'agent_debug'`
  console.log(`Agent debug logging is ${row?.value === true ? 'on' : 'off'}.`)
}
