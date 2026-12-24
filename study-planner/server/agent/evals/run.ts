/**
 * Live eval runner: calls the REAL Gemini API through runLevi (the production loop) for each case in cases.json.
 *
 * COSTS MONEY. Without --yes it only shows which cases would run and about how many Gemini requests that takes.
 * Free checks come first: npm test (a scripted model). Then run only the cases a change touches, once.
 *
 *   npx jiti server/agent/evals/run.ts --only notes-add         # the estimate, no API calls
 *   npx jiti server/agent/evals/run.ts --only notes-add --yes   # really run them
 *   npx jiti server/agent/evals/run.ts --only a --yes --max-requests 100   # stops at this many requests (default 40)
 *   npx jiti server/agent/evals/run.ts --only tired    # cases whose id contains "tired" ("notes-" and "help-" are the notes and app-help sets)
 *   npx jiti server/agent/evals/run.ts --skip notes-,help- --shard 1/6   # one sixth of the agenda cases
 *   npx jiti server/agent/evals/run.ts --only help-pin-en,tired-en   # several, comma separated
 *   npx jiti server/agent/evals/run.ts --list          # list cases, no API calls
 *   npx jiti server/agent/evals/run.ts --out evals.json
 *   npx jiti server/agent/evals/run.ts --repeat 3      # run every case 3 times and report pass rates
 *
 * Needs GEMINI_API_KEY (loaded from ./.env when present). A case takes about three Gemini requests.
 */
import { writeFileSync } from 'node:fs'
import { runLevi } from '../levi'
import { createLlm } from '../llm'
import type { LlmClient } from '../../harness'
import { AGENT_MODEL } from '../config'
import { PROMPT_VERSION } from '../prompts/system'
import { costOf } from '../usage'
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
  const skip = valueOf('--skip')?.split(',') ?? []
  // --shard 2/6: the second of six equal parts, so parts can run side by side.
  const [part, parts] = (valueOf('--shard') ?? '1/1').split('/').map(Number) as [number, number]
  const cases = EVAL_CASES.filter((c) => (!only || only.split(',').some((o) => c.id.includes(o))) && !skip.some((s) => c.id.startsWith(s))).filter((_, i) => i % parts === part - 1)
  if (flag('--list')) {
    for (const c of cases) console.log(`${c.id.padEnd(36)} [${c.profile}/${c.fixture}] ${c.message}`)
    return
  }
  const repeat = Math.max(1, Math.trunc(Number(valueOf('--repeat') ?? 1)) || 1)
  const maxRequests = Math.max(1, Math.trunc(Number(valueOf('--max-requests') ?? 40)) || 40)
  const estimate = cases.length * repeat * 3
  if (!flag('--yes')) {
    for (const c of cases) console.log(c.id)
    console.log(`\n${cases.length} case(s) x ${repeat} = about ${estimate} paid Gemini requests (it stops at ${maxRequests}). Nothing was sent. Add --yes to run.`)
    return
  }
  if (!process.env.GEMINI_API_KEY) {
    console.error('GEMINI_API_KEY is not set')
    process.exit(2)
  }
  const run = runLevi
  let requests = 0
  const used = { input: 0, cached: 0, output: 0, noUsage: 0 }
  const cost = (u: typeof used) => costOf(AGENT_MODEL, { inputTokens: u.input, cachedTokens: u.cached, outputTokens: u.output })
  // One try per request: the retries of the app would be paid (or refused) requests that nobody counted.
  const llm = createLlm(process.env.GEMINI_API_KEY, 0)
  const client: LlmClient = {
    async generate(request, hooks) {
      if (requests >= maxRequests) {
        console.error(`\nStopped at the limit of ${maxRequests} requests (--max-requests).`)
        process.exit(3)
      }
      requests++
      const reply = await llm.generate(request, hooks)
      if (reply.usage) {
        used.input += reply.usage.inputTokens
        used.cached += reply.usage.cachedTokens
        used.output += reply.usage.outputTokens + reply.usage.thoughtTokens
      } else used.noUsage++
      return reply
    }
  }
  const out = valueOf('--out')
  console.log(`loop=levi repeat=${repeat} model=${AGENT_MODEL} prompt=${PROMPT_VERSION} cases=${cases.length}\n`)

  const rows: unknown[] = []
  let failed = 0
  /** Answers with internal text that the guard caught: not a failure for the student, but worth knowing. */
  let caught = 0
  const passes = new Map<string, number>()
  for (let n = 1; n <= repeat; n++) for (const c of cases) {
    const snapshot = loadFixture(c.fixture)
    const ask = () => run({ message: c.message, history: c.history, openProposal: c.openProposal, uiContext: c.uiContext, snapshot, profile: loadProfile(c.profile), client })
    const before = { ...used, requests }
    let started = Date.now()
    let result = await ask()
    if (result.warnings.some((w) => /spend(?:ing)? cap/i.test(w))) {
      console.error('Stopped: Gemini refuses calls because of the spending cap. Levi in the app uses the same key.')
      process.exit(3)
    }
    // A rate-limited run says nothing about the agent: wait for the quota window and try the case again.
    for (let retry = 1; retry <= 3 && result.warnings.some((w) => w.startsWith('llm:rate_limited')); retry++) {
      console.log(`     rate limited, waiting 60s (retry ${retry}/3)`)
      await new Promise((r) => setTimeout(r, 60_000))
      started = Date.now()
      result = await ask()
    }
    const ms = Date.now() - started
    const failures = evaluate(c, result, snapshot)
    if (failures.length) failed++
    if (result.warnings.some((w) => w.includes('internal_text'))) caught++
    passes.set(c.id, (passes.get(c.id) ?? 0) + (failures.length ? 0 : 1))
    console.log(`${failures.length ? 'FAIL' : 'PASS'} ${c.id} (${ms} ms, ${result.steps} steps, tools: ${result.toolCalls.map((t) => t.name + (t.ok ? '' : '!')).join(',') || '-'})`)
    console.log(`     intent=${result.reply.intent} reply="${result.reply.replyText}"`)
    for (const f of failures) console.log(`     - ${f}`)
    for (const w of result.warnings) console.log(`     (warning) ${w}`)
    const spent = { requests: requests - before.requests, input: used.input - before.input, cached: used.cached - before.cached, output: used.output - before.output, noUsage: 0 }
    console.log(`     cost $${cost(spent).toFixed(4)}: ${spent.requests} requests, ${spent.input} tokens in (${spent.cached} cached), ${spent.output} out`)
    rows.push({ id: c.id, run: n, ms, spent: { ...spent, dollars: cost(spent) }, steps: result.steps, failures, warnings: result.warnings, reply: result.reply, toolCalls: result.toolCalls })
    if (out) writeFileSync(out, JSON.stringify({ model: AGENT_MODEL, promptVersion: PROMPT_VERSION, rows }, null, 2))
  }
  if (repeat > 1) {
    console.log('')
    for (const [id, p] of passes) console.log(`${p}/${repeat} ${id}`)
  }
  const total = cases.length * repeat
  console.log(`\n${requests} Gemini requests sent, about $${cost(used).toFixed(4)}, $${(cost(used) / total).toFixed(4)} per case${used.noUsage ? ` (${used.noUsage} without token counts)` : ''}`)
  if (caught) console.log(`\nguard: internal text caught in ${caught} answer(s)`)
  console.log(`\n${total - failed}/${total} passed`)
  if (failed) process.exit(1)
}

main()
