import { GoogleGenAI } from '@google/genai'

const apiKey = process.env.GEMINI_API_KEY
const model = 'gemini-3.5-flash-lite'

if (!apiKey) {
  console.error('❌ GEMINI_API_KEY is missing in .env')
  process.exit(1)
}

console.log(`Testing Gemini API with model "${model}"...`)

const ai = new GoogleGenAI({ apiKey })

try {
  // Same API as the app: the Interactions API, stateless.
  const interaction = await ai.interactions.create({ model, store: false, input: 'Reply with: Hello! Gemini API is working.' })

  console.log('✅ Success!')
  console.log('Reply:', interaction.output_text ?? interaction.steps?.filter((s) => s.type === 'model_output').flatMap((s) => s.content ?? []).map((c) => ('text' in c ? c.text : '')).join(''))
} catch (err: unknown) {
  console.error('❌ Gemini API request failed!')

  if (err && typeof err === 'object') {
    const e = err as { status?: number; message?: string }
    if (e.status) console.error('HTTP Status:', e.status)
    console.error('Message:', e.message ?? err)
  } else {
    console.error('Error:', err)
  }

  process.exit(1)
}
