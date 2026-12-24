import { z } from 'zod'
import { noteSummary, revisionSources, withSummary } from '#shared/utils/notes'
import { classifyLlmError } from '../../harness'
import { AGENT_MODEL } from '../../agent/config'
import { writeRevisionSummary } from '../../agent/notes/writer'
import { detachRevisionsQuery } from '../../utils/mutations'

const bodySchema = z.object({ today: isoDateSchema, taskId: z.number().int().positive() })

/** Writes or updates the AI part of a revision note. Costs nothing when the topic notes did not change. */
export default defineApiHandler(async (event) => {
  const profileId = requireProfileId(event)
  const { today, taskId } = await parseBody(event, bodySchema)
  const [snapshot, profile] = await Promise.all([loadSnapshot(profileId, today), loadProfile(profileId)])
  const task = snapshot.items.find((i) => i.id === taskId && i.kind === 'revision')
  if (!task) return fail(event, 404, 'not_found')
  const sources = revisionSources(task, snapshot)
  if (!sources.topics.length || noteSummary(task.notes)?.from === sources.from) return ok({ updated: false })

  const { geminiApiKey } = serverConfig()
  if (!geminiApiKey) return fail(event, 503, 'ai_unavailable')
  const { block } = await checkAiLimits(profileId)
  if (block) return fail(event, 429, block)
  let summary
  try {
    summary = await withUsage({ apiKey: geminiApiKey, feature: 'revision_summary', profileId }, (client) => writeRevisionSummary(client, sources, task.subject, profile?.locale ?? 'en'))
  } catch (err) {
    const e = classifyLlmError(err)
    console.warn(`[revision-summary] gemini failed: ${e.code}`)
    void logError(
      { source: 'ai_revision_note', route: '/api/ai/revision-summary', method: 'POST', status: e.status ?? null, code: e.code, message: e.message, detail: { model: AGENT_MODEL }, profileId },
      { event }
    )
  }
  if (!summary) return fail(event, 503, 'ai_unavailable')

  // The student may have saved their own text meanwhile: put the summary in the note as it is now, and only if it still is.
  const sql = useDb()
  await sql.transaction((txn) => [detachRevisionsQuery(txn, profileId)])
  for (let i = 0; i < 3; i++) {
    const rows = await sql`SELECT notes FROM study_items WHERE id = ${taskId} AND profile_id = ${profileId}`
    if (!rows[0]) return fail(event, 404, 'not_found')
    const before = String(rows[0].notes)
    const saved = await sql`UPDATE study_items SET notes = ${withSummary(before, summary)}
      WHERE id = ${taskId} AND profile_id = ${profileId} AND notes = ${before} RETURNING id`
    if (saved.length) return ok({ updated: true })
  }
  return fail(event, 409, 'agenda_changed')
})
