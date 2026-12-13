import { GoogleGenAI } from '@google/genai'
import { z } from 'zod'
import { planExam } from '#shared/utils/exam-plan-ai'
import { classifyGeminiError, withGeminiRetry } from '../../agent/client'
import { AGENT_MODEL, MODEL_TIMEOUT_MS } from '../../agent/config'
import { buildExamPlanSystemPrompt, buildExamPlanUserPrompt } from '../../agent/prompts/exam-plan'

const bodySchema = z.object({
  today: isoDateSchema,
  title: z.string().trim().min(1).max(128),
  subject: z.string().trim().min(1).max(64).optional(),
  examDate: isoDateSchema,
  topics: z
    .array(z.object({ name: z.string().trim().min(1).max(200), estMinutes: z.number().optional() }))
    .min(1)
    .max(40)
})

/** Proposes dates + minutes for exam topics. Gemini suggests; code validates and repairs. Never fails because of the model. */
export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const b = await parseBody(event, bodySchema)
  if (b.examDate <= b.today) return fail(event, 409, 'exam_in_past')
  const [snapshot, profile] = await Promise.all([loadSnapshot(profileId, b.today), loadProfile(profileId)])
  const locale = profile?.locale === 'nl' ? 'nl' : 'en'
  const { geminiApiKey } = serverConfig()

  let modelError: unknown = null
  const result = await planExam(
    { subject: b.subject ?? b.title.slice(0, 64), title: b.title, examDate: b.examDate, topics: b.topics },
    snapshot,
    async (ctx) => {
      if (!geminiApiKey) throw new Error('no_key')
      const ai = new GoogleGenAI({ apiKey: geminiApiKey })
      const res = await withGeminiRetry(() => ai.models.generateContent({
        model: AGENT_MODEL,
        contents: buildExamPlanUserPrompt(ctx),
        config: {
          systemInstruction: buildExamPlanSystemPrompt(locale),
          temperature: 0.2,
          responseMimeType: 'application/json',
          abortSignal: AbortSignal.timeout(MODEL_TIMEOUT_MS)
        }
      })).catch((err) => {
        modelError = err
        throw err
      })
      return res.text ?? ''
    },
    locale
  )

  // Developer error log: no topic names or titles, only counts and provider codes.
  const detail = { total: b.topics.length, model: AGENT_MODEL }
  const base = { source: 'ai_exam_plan', route: '/api/exams/plan', method: 'POST', profileId }
  if (result.source === 'fallback') {
    const e = modelError ? classifyGeminiError(modelError) : null
    void logError(
      { ...base, status: e?.status ?? null, code: e?.code ?? (geminiApiKey ? 'invalid_plan' : 'no_key'), message: e?.message ?? 'fallback plan used', detail },
      { event }
    )
  } else if (result.source === 'mixed') {
    void logError({ ...base, code: 'ai_plan_repaired', detail: { ...detail, repairedCount: result.repairedCount } }, { event })
  }
  return ok(result)
})
