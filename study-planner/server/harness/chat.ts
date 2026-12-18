// Try the harness in a terminal:  node --env-file=.env --import jiti/register server/harness/chat.ts
// Sessions are in memory. To persist them, set HARNESS_DATABASE_URL (a Neon branch with the schema applied)
// and optionally HARNESS_PROFILE_ID (default 1); resume with: ... chat.ts <sessionId>
import { createInterface } from 'node:readline'
import { neon } from '@neondatabase/serverless'
import { z } from 'zod'
import { createAgent, defineTool, geminiClient, memoryStore, neonStore } from './index'

const url = process.env.HARNESS_DATABASE_URL
const profileId = Number(process.env.HARNESS_PROFILE_ID ?? 1)

const agent = createAgent({
  llm: geminiClient({ apiKey: process.env.GEMINI_API_KEY ?? '' }),
  store: url ? neonStore(neon(url)) : memoryStore(),
  instructions: 'You are a friendly study assistant. Answer briefly. Use tools when they help.',
  tools: [
    defineTool({
      name: 'get_exams',
      description: 'List the upcoming exams.',
      schema: z.object({}),
      run: () => [
        { subject: 'Maths', date: '2027-01-12' },
        { subject: 'Biology', date: '2027-01-20' }
      ]
    })
  ]
})

let sessionId: string | undefined = process.argv[2]
const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'you> ' })
console.log(`Store: ${url ? 'Neon' : 'in memory'}. Ctrl+C to quit.`)
rl.prompt()
for await (const line of rl) {
  const message = line.trim()
  if (message) {
    try {
      const result = await agent.send({ message, profileId, sessionId, context: `Today: ${new Date().toISOString().slice(0, 10)}` })
      sessionId = result.sessionId
      for (const call of result.toolCalls) console.log(`  [${call.name}] ${JSON.stringify(call.args)}`)
      console.log(`agent> ${result.text}\n(session ${sessionId})`)
    } catch (err) {
      console.error(`error: ${err instanceof Error ? err.message : err}`)
    }
  }
  rl.prompt()
}
