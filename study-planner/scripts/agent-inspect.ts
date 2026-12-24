/**
 * Inspects the assembled Levi agent prompt, ontology, active skills, context, and tool declarations.
 *
 *   npm run agent:inspect
 *   npm run agent:inspect -- --fixture overdue --profile noor_nl --message "Ik loop achter"
 *   npm run agent:inspect -- --tools
 */
import { AGENT_MODEL } from '../server/agent/config'
import { buildContextText } from '../server/agent/context'
import { checkInputGuardrails } from '../server/agent/guardrails'
import { buildSystemPrompt, PROMPT_VERSION } from '../server/agent/prompts/system'
import { AGENT_SKILLS, getSkill, messageInstructions } from '../server/agent/skills'
import { buildFunctionDeclarations, TOOLS } from '../server/agent/tools'
import { loadFixture, loadProfile } from '../server/agent/evals/fixtures'

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const valueOf = (name: string, fallback: string) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback
}

const fixtureName = valueOf('--fixture', 'calm')
const profileName = valueOf('--profile', 'sam_en')
const message = valueOf('--message', "How is my progress and what's in my Maths exam?")

const snapshot = loadFixture(fixtureName)
const profile = loadProfile(profileName)
const inputCheck = checkInputGuardrails(message, profile.locale)
// --skills agenda,notes shows them as if Levi had loaded them.
const skills = valueOf('--skills', '').split(',').flatMap((id) => getSkill(id) ?? [])
const systemPrompt = buildSystemPrompt()
const contextText = buildContextText(snapshot, profile)
const skillText = skills.map((s) => `## ${s.id}\n${s.guidance.map((g) => `- ${g}`).join('\n')}`).join('\n\n')
const fullPrompt = [systemPrompt, skillText, messageInstructions(inputCheck.sanitizedMessage), contextText].filter(Boolean).join('\n\n')
const declarations = buildFunctionDeclarations()

console.log(`=== Levi Agent Inspector ===`)
console.log(`Model:          ${AGENT_MODEL}`)
console.log(`Prompt version: ${PROMPT_VERSION}`)
console.log(`Fixture:        ${fixtureName} (today=${snapshot.today})`)
console.log(`Profile:        ${profileName} (${profile.name}, ${profile.schoolYear}, locale=${profile.locale})`)
console.log(`Message:        ${JSON.stringify(message)}`)
console.log(`Guardrails:     ${inputCheck.warnings.length ? inputCheck.warnings.join(', ') : 'clean'}`)
console.log(`Active skills:  ${skills.length ? skills.map((s) => s.id).join(', ') : '(none)'}`)
console.log(`Tools (${TOOLS.length}):     ${TOOLS.map((t) => t.name).join(', ')}`)
console.log(`System prompt:  ${systemPrompt.length} chars`)
for (const s of AGENT_SKILLS) console.log(`Skill ${s.id.padEnd(9)} ${s.guidance.join('\n').length} chars${s.toolNames ? `, tools ${s.toolNames.join(', ')}` : ''}`)
console.log(`Prompt size:    ${fullPrompt.length} chars (~${Math.ceil(fullPrompt.length / 4)} tokens)`)
console.log(`Tool schema:    ${JSON.stringify(declarations).length} chars (~${Math.ceil(JSON.stringify(declarations).length / 4)} tokens)`)
console.log('\n--- SYSTEM PROMPT + CONTEXT ---\n')
console.log(fullPrompt)

if (flag('--tools')) {
  console.log('\n--- TOOL DECLARATIONS ---\n')
  console.log(JSON.stringify(declarations, null, 2))
}
