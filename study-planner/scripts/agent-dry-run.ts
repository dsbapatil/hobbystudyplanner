/**
 * Runs a local dry-run (default, zero API cost) or live Gemini run (--live) of the Levi agent.
 *
 *   npm run agent:dry-run -- --fixture overdue --profile sam_en --message "I'm behind, help me catch up"
 *   npm run agent:dry-run -- --live --fixture calm --profile sam_en --message "How is my progress?"
 */
import { checkInputGuardrails } from '../server/agent/guardrails'
import { runLevi as runAgent } from '../server/agent/levi'
import { selectRelevantSkills } from '../server/agent/skills'
import { executeTool } from '../server/agent/tools'
import { loadFixture, loadProfile } from '../server/agent/evals/fixtures'

try {
  process.loadEnvFile('.env')
} catch {
  /* env may come from the shell */
}

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const valueOf = (name: string, fallback: string) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback
}

const fixtureName = valueOf('--fixture', 'calm')
const profileName = valueOf('--profile', 'sam_en')
const message = valueOf('--message', 'How is my study progress so far?')
const live = flag('--live')

async function main() {
  const snapshot = loadFixture(fixtureName)
  const profile = loadProfile(profileName)

  if (live) {
    if (!process.env.GEMINI_API_KEY) {
      console.error('GEMINI_API_KEY is not set; omit --live for an offline dry-run.')
      process.exit(2)
    }
    const started = Date.now()
    const result = await runAgent({ message, snapshot, profile })
    console.log(JSON.stringify({ ms: Date.now() - started, ...result }, null, 2))
    return
  }

  const inputCheck = checkInputGuardrails(message, profile.locale)
  const skills = selectRelevantSkills(inputCheck.sanitizedMessage, snapshot)
  const ctx = { snapshot, profile }

  const progress = executeTool('get_progress', {}, ctx).result
  const exams = executeTool('get_exams', {}, ctx).result
  const overdue = (executeTool('get_agenda', {}, ctx).result as { overdue?: unknown }).overdue
  const firstExamId = snapshot.exams.find((e) => e.examDate >= snapshot.today)?.id
  const examScope = firstExamId != null ? executeTool('get_exams', { exam_id: firstExamId }, ctx).result : null

  console.log(
    JSON.stringify(
      {
        mode: 'offline_dry_run',
        fixture: fixtureName,
        profile: profileName,
        message,
        inputGuardrails: inputCheck,
        skillsSelected: skills.map((s) => s.id),
        diagnostics: { progress, exams, overdue, ...(examScope ? { sampleExamScope: examScope } : {}) }
      },
      null,
      2
    )
  )
}

main()
