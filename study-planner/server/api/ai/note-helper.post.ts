import { z } from 'zod'
import { MAX_NOTE_CHARS } from '#shared/utils/notes'
import { classifyLlmError } from '../../harness'
import { AGENT_MODEL } from '../../agent/config'
import { answerNoteRequest } from '../../agent/notes/writer'

const bodySchema = z
  .object({
    mode: z.enum(['formula', 'diagram', 'write', 'rewrite']),
    prompt: z.string().trim().max(500).default(''),
    note: z.string().max(MAX_NOTE_CHARS).default(''),
    subject: z.string().trim().max(80).optional(),
    topic: z.string().trim().max(160).optional(),
    locale: z.enum(['en', 'nl']).default('en')
  })
  .refine((b) => (b.mode === 'rewrite' ? b.note.trim().length > 0 : b.prompt.length > 0), { message: 'nothing_to_do' })

export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  const { geminiApiKey } = serverConfig()
  if (!geminiApiKey) return fail(event, 503, 'ai_unavailable')

  const { block } = await checkAiLimits(profileId)
  if (block) return fail(event, 429, block)

  try {
    const answer = await withUsage({ apiKey: geminiApiKey, feature: 'note_buttons', profileId }, (client) => answerNoteRequest(client, b))
    return answer ? ok(answer) : fail(event, 503, 'ai_unavailable')
  } catch (err) {
    const e = classifyLlmError(err)
    console.warn(`[note-helper] gemini failed: ${e.code}`)
    void logError(
      { source: 'ai_note_helper', route: '/api/ai/note-helper', method: 'POST', status: e.status ?? null, code: e.code, message: e.message, detail: { mode: b.mode, model: AGENT_MODEL }, profileId },
      { event }
    )
    return fail(event, 503, 'ai_unavailable')
  }
})
