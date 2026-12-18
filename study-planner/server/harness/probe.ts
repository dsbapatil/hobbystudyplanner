import { z } from 'zod'
import { createAgent, defineTool, geminiClient, memoryStore } from './index'
const inner = geminiClient({ apiKey: process.env.GEMINI_API_KEY ?? '' })
const agent = createAgent({
  llm: { async generate(r) {
    const c = await inner.generate(r)
    console.log('  model parts:', c.parts!.map((p) => `${p.functionCall?.name ?? 'text'}${p.thoughtSignature ? '+sig' : ''}`).join(', '))
    return c
  } },
  store: memoryStore(),
  instructions: 'You are a test assistant. When asked to do two things, make both function calls in parallel in one response.',
  tools: [defineTool({ name: 'get_exams', description: 'List exams', schema: z.object({}), run: () => [{ subject: 'Maths' }] })]
})
const a = await agent.send({ message: 'In ONE response, in parallel and in this order: 1) call update_state saving nickname=Bolt, 2) call get_exams.', profileId: 1 })
console.log('turn 1:', a.toolCalls.map((c) => c.name), a.text)
const b = await agent.send({ message: 'Which exam did you find?', profileId: 1, sessionId: a.sessionId })
console.log('turn 2 ok:', b.text)
