/**
 * Live eval runner: calls the REAL Gemini API through runAgent for each case in cases.json.
 *
 *   npx jiti server/agent/evals/run.ts                 # all cases
 *   npx jiti server/agent/evals/run.ts --only tired    # cases whose id contains "tired"
 *   npx jiti server/agent/evals/run.ts --list          # list cases, no API calls
 *   npx jiti server/agent/evals/run.ts --out evals.json
 *
 * Needs GEMINI_API_KEY (loaded from ./.env when present). Costs about one to four Gemini calls per case.
 */
import { writeFileSync } from 'node:fs'
import { runAgent } from '../loop'
import { AGENT_MODEL } from '../config'
import { PROMPT_VERSION } from '../prompts/system'
import { evaluate } from './evaluate'
import { EVAL_CASES, loadFixture, loadProfile } from './fixtures'

try {
  process.loadEnvFile('.env')
} catch {
  /* env may come from the shell */
}

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const valueOf = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

async function main() {
  const only = valueOf('--only')
  const cases = EVAL_CASES.filter((c) => !only || c.id.includes(only))
  if (flag('--list')) {
    for (const c of cases) console.log(`${c.id.padEnd(36)} [${c.profile}/${c.fixture}] ${c.message}`)
    return
  }
  if (!process.env.GEMINI_API_KEY) {
    console.error('GEMINI_API_KEY is not set')
    process.exit(2)
  }
  console.log(`model=${AGENT_MODEL} prompt=${PROMPT_VERSION} cases=${cases.length}\n`)

  const rows: unknown[] = []
  let failed = 0
  for (const c of cases) {
    const snapshot = loadFixture(c.fixture)
    const started = Date.now()
    const result = await runAgent({ message: c.message, history: c.history, snapshot, profile: loadProfile(c.profile) })
    const ms = Date.now() - started
    const failures = evaluate(c, result, snapshot)
    if (failures.length) failed++
    console.log(`${failures.length ? 'FAIL' : 'PASS'} ${c.id} (${ms} ms, ${result.steps} steps, tools: ${result.toolCalls.map((t) => t.name + (t.ok ? '' : '!')).join(',') || '-'})`)
    console.log(`     intent=${result.reply.intent} reply="${result.reply.replyText}"`)
    for (const f of failures) console.log(`     - ${f}`)
    for (const w of result.warnings) console.log(`     (warning) ${w}`)
    rows.push({ id: c.id, ms, steps: result.steps, failures, warnings: result.warnings, reply: result.reply, toolCalls: result.toolCalls })
  }
  console.log(`\n${cases.length - failed}/${cases.length} passed`)
  const out = valueOf('--out')
  if (out) writeFileSync(out, JSON.stringify({ model: AGENT_MODEL, promptVersion: PROMPT_VERSION, rows }, null, 2))
  if (failed) process.exit(1)
}

main()
