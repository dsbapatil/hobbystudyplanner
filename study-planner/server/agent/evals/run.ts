/**
 * Live eval runner: calls the REAL Gemini API through runLevi (the production loop) for each case in cases.json.
 *
 *   npx jiti server/agent/evals/run.ts                 # all cases
 *   npx jiti server/agent/evals/run.ts --only tired    # cases whose id contains "tired"
 *   npx jiti server/agent/evals/run.ts --list          # list cases, no API calls
 *   npx jiti server/agent/evals/run.ts --out evals.json
 *   npx jiti server/agent/evals/run.ts --repeat 3      # run every case 3 times and report pass rates
 *   npx jiti server/agent/evals/run.ts --classic       # run the old loop (loop.ts) instead of production's levi.ts
 *
 * Needs GEMINI_API_KEY (loaded from ./.env when present). Costs about one to four Gemini calls per case.
 */
import { writeFileSync } from 'node:fs'
import { runAgent } from '../loop'
import { runLevi } from '../levi'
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
  const run = flag('--classic') ? runAgent : runLevi
  const repeat = Math.max(1, Math.trunc(Number(valueOf('--repeat') ?? 1)) || 1)
  const out = valueOf('--out')
  console.log(`loop=${flag('--classic') ? 'classic' : 'levi'} repeat=${repeat} model=${AGENT_MODEL} prompt=${PROMPT_VERSION} cases=${cases.length}\n`)

  const rows: unknown[] = []
  let failed = 0
  const passes = new Map<string, number>()
  for (let n = 1; n <= repeat; n++) for (const c of cases) {
    const snapshot = loadFixture(c.fixture)
    let started = Date.now()
    let result = await run({ message: c.message, history: c.history, openProposal: c.openProposal, snapshot, profile: loadProfile(c.profile) })
    // A rate-limited run says nothing about the agent: wait for the quota window and try the case again.
    for (let retry = 1; retry <= 3 && result.warnings.some((w) => w.startsWith('gemini:rate_limited')); retry++) {
      console.log(`     rate limited, waiting 60s (retry ${retry}/3)`)
      await new Promise((r) => setTimeout(r, 60_000))
      started = Date.now()
      result = await run({ message: c.message, history: c.history, openProposal: c.openProposal, snapshot, profile: loadProfile(c.profile) })
    }
    const ms = Date.now() - started
    const failures = evaluate(c, result, snapshot)
    if (failures.length) failed++
    passes.set(c.id, (passes.get(c.id) ?? 0) + (failures.length ? 0 : 1))
    console.log(`${failures.length ? 'FAIL' : 'PASS'} ${c.id} (${ms} ms, ${result.steps} steps, tools: ${result.toolCalls.map((t) => t.name + (t.ok ? '' : '!')).join(',') || '-'})`)
    console.log(`     intent=${result.reply.intent} reply="${result.reply.replyText}"`)
    for (const f of failures) console.log(`     - ${f}`)
    for (const w of result.warnings) console.log(`     (warning) ${w}`)
    rows.push({ id: c.id, run: n, ms, steps: result.steps, failures, warnings: result.warnings, reply: result.reply, toolCalls: result.toolCalls })
    if (out) writeFileSync(out, JSON.stringify({ model: AGENT_MODEL, promptVersion: PROMPT_VERSION, rows }, null, 2))
  }
  if (repeat > 1) {
    console.log('')
    for (const [id, p] of passes) console.log(`${p}/${repeat} ${id}`)
  }
  const total = cases.length * repeat
  console.log(`\n${total - failed}/${total} passed`)
  if (failed) process.exit(1)
}

main()
