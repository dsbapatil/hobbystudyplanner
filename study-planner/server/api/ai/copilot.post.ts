import { z } from 'zod'
import type { StudentProfile } from '#shared/types/planner'
import { createGeminiClient } from '../../agent/client'
import { MAX_HISTORY_MESSAGES, MAX_MESSAGE_CHARS } from '../../agent/config'
import { runAgent } from '../../agent/loop'

const FALLBACK_PROFILE: StudentProfile = {
  name: 'Student',
  schoolYear: '',
  locale: 'en',
  subjects: [],
  notes: ''
}

const bodySchema = z.object({
  today: isoDateSchema,
  message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(MAX_MESSAGE_CHARS) }))
    .max(MAX_HISTORY_MESSAGES * 2)
    .optional()
})

export default defineApiHandler(async (event) => {
  const b = await parseBody(event, bodySchema)
  const [snapshot, profile] = await Promise.all([loadSnapshot(b.today), loadProfile()])
  const { geminiApiKey } = serverConfig()

  const result = await runAgent({
    message: b.message,
    history: b.history,
    snapshot,
    profile: profile ?? FALLBACK_PROFILE,
    client: geminiApiKey ? createGeminiClient(geminiApiKey) : undefined
  })

  if (result.warnings.length > 0) console.warn('[copilot]', result.warnings)
  return ok({ ...result.reply, ...(result.proposedItem ? { proposedItem: result.proposedItem } : {}) })
})
