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
  const response = await ai.models.generateContent({
    model,
    contents: 'Reply with: Hello! Gemini API is working.'
  })

  console.log('✅ Success!')
  console.log('Reply:', response.text)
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
