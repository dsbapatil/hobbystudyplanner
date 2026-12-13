import { GoogleGenAI } from '@google/genai'
import { z } from 'zod'
import { sanitizeNoteHtml } from '#shared/utils/notes'
import { classifyGeminiError, withGeminiRetry } from '../../agent/client'
import { AGENT_MODEL, MODEL_TIMEOUT_MS } from '../../agent/config'

const bodySchema = z.object({
  mode: z.enum(['formula', 'diagram', 'summary']),
  prompt: z.string().trim().min(1).max(500),
  subject: z.string().trim().max(80).optional(),
  topic: z.string().trim().max(160).optional(),
  locale: z.enum(['en', 'nl']).default('en')
})

const responseSchema = {
  type: 'object',
  properties: {
    label: { type: 'string', description: 'Short friendly title (3-6 words)' },
    latex: { type: 'string', description: 'Clean KaTeX LaTeX expression without surrounding $ signs (for formula mode)' },
    mermaid: { type: 'string', description: 'Valid Mermaid diagram code like graph TD ... without ``` fences (for diagram mode)' },
    html: { type: 'string', description: 'Simple kid-friendly HTML using only <h3>, <p>, <ul>, <li>, <b>, <i>, <mark> (for summary mode)' }
  },
  required: ['label']
}

function buildPrompt(b: z.infer<typeof bodySchema>): string {
  const lang = b.locale === 'nl' ? 'Dutch' : 'English'
  const ctx = [b.subject ? `Subject: ${b.subject}` : '', b.topic ? `Topic: ${b.topic}` : ''].filter(Boolean).join(', ')
  if (b.mode === 'formula') {
    return `You help a 14-16 year old student write a math/science formula (${ctx}). Reply in ${lang} for the label.
Student request: "${b.prompt}"
Return JSON with:
- "label": short clear name of the formula in ${lang}
- "latex": valid KaTeX LaTeX ONLY (no $ or $$ delimiters, no extra prose).`
  }
  if (b.mode === 'diagram') {
    return `You help a 14-16 year old student draw a clean study diagram (${ctx}). Use ${lang} labels inside the diagram.
Student request: "${b.prompt}"
Return JSON with:
- "label": short clear title in ${lang}
- "mermaid": valid Mermaid syntax (prefer "graph TD" or "graph LR" with 4-7 simple nodes, short labels in quotes like A["Step 1"], no markdown fences).`
  }
  return `You help a 14-16 year old student write clear, easy-to-remember study notes (${ctx}). Reply in ${lang}.
Student request: "${b.prompt}"
Return JSON with:
- "label": short title in ${lang}
- "html": concise study notes using ONLY simple HTML tags (<h3>, <p>, <ul>, <li>, <b>, <i>, <mark>). Keep it short, clear, and teen-friendly.`
}

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  const { geminiApiKey } = serverConfig()
  if (!geminiApiKey) return fail(event, 503, 'ai_unavailable')

  const ai = new GoogleGenAI({ apiKey: geminiApiKey })
  try {
    const res = await withGeminiRetry(() => ai.models.generateContent({
      model: AGENT_MODEL,
      contents: buildPrompt(b),
      config: {
        temperature: 0.3,
        responseMimeType: 'application/json',
        responseJsonSchema: responseSchema,
        abortSignal: AbortSignal.timeout(MODEL_TIMEOUT_MS)
      }
    }))
    const parsed = JSON.parse(res.text || '{}') as { label?: string; latex?: string; mermaid?: string; html?: string }
    return ok({
      label: (parsed.label ?? b.prompt).trim().slice(0, 80),
      ...(parsed.latex ? { latex: parsed.latex.replace(/^\$+|\$+$/g, '').trim() } : {}),
      ...(parsed.mermaid ? { mermaid: parsed.mermaid.replace(/^```(?:mermaid)?\s*|\s*```$/gi, '').trim() } : {}),
      ...(parsed.html ? { html: sanitizeNoteHtml(parsed.html) } : {})
    })
  } catch (err) {
    const e = classifyGeminiError(err)
    console.warn(`[note-helper] gemini failed: ${e.code}`)
    void logError(
      { source: 'ai_note_helper', route: '/api/ai/note-helper', method: 'POST', status: e.status ?? null, code: e.code, message: e.message, detail: { mode: b.mode, model: AGENT_MODEL }, profileId },
      { event }
    )
    return fail(event, 503, 'ai_unavailable')
  }
})
