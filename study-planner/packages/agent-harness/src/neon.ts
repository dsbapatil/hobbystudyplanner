import type { NeonQueryFunction } from '@neondatabase/serverless'
import type { Content } from '@google/genai'
import { normalizeState } from './memory.ts'
import { freshSession, titleOf, type AgentStore } from './store.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Postgres on Neon. Tables: see schema.sql in this package. */
export function neonStore(sql: NeonQueryFunction<false, false>, { retentionDays = 90 } = {}): AgentStore {
  return {
    async log(sessionId, { turn, step, kind, data }) {
      await sql`INSERT INTO agent_debug_logs (session_id, turn_index, step, kind, data)
                VALUES (${sessionId}, ${turn}, ${step}, ${kind}, ${JSON.stringify(data)}::jsonb)`
    },
    async create(profileId) {
      const [, rows] = await sql.transaction((tx) => [
        tx`DELETE FROM agent_sessions WHERE profile_id = ${profileId} AND updated_at < NOW() - make_interval(days => ${retentionDays})`,
        tx`INSERT INTO agent_sessions (profile_id) VALUES (${profileId}) RETURNING id`
      ])
      return freshSession(String(rows![0]!.id))
    },
    async load(sessionId, profileId) {
      if (!UUID.test(sessionId)) return null
      const [sessions, turns, last] = await sql.transaction((tx) => [
        tx`SELECT state FROM agent_sessions WHERE id = ${sessionId} AND profile_id = ${profileId}`,
        tx`SELECT t.turn_index, t.user_text, t.reply, t.contents FROM agent_turns t JOIN agent_sessions s ON s.id = t.session_id
           WHERE t.session_id = ${sessionId} AND t.turn_index >= COALESCE((s.state->>'summarizedThrough')::int, 0)
           ORDER BY t.turn_index`,
        tx`SELECT COALESCE(MAX(turn_index) + 1, 0) AS next FROM agent_turns WHERE session_id = ${sessionId}`
      ])
      const session = sessions![0]
      if (!session) return null
      return {
        id: sessionId,
        state: normalizeState(session.state),
        turns: turns!.map((t) => ({ index: Number(t.turn_index), userText: t.user_text, reply: t.reply, contents: t.contents as Content[] })),
        nextTurn: Number(last![0]!.next)
      }
    },
    async saveTurn(sessionId, turn, state) {
      // One statement, so it is atomic. The primary key rejects a second save of the same turn.
      await sql`
        WITH t AS (
          INSERT INTO agent_turns (session_id, turn_index, user_text, reply, contents, tool_results)
          VALUES (${sessionId}, ${turn.index}, ${turn.userText}, ${turn.reply}, ${JSON.stringify(turn.contents)}::jsonb, ${JSON.stringify(turn.toolResults ?? {})}::jsonb)
          RETURNING session_id
        )
        UPDATE agent_sessions SET state = ${JSON.stringify(state)}::jsonb, updated_at = NOW()
        WHERE id IN (SELECT session_id FROM t)`
    },
    async toolResult(sessionId, key) {
      const rows = await sql`SELECT tool_results->>${key} AS value FROM agent_turns WHERE session_id = ${sessionId} AND tool_results->>${key} IS NOT NULL LIMIT 1`
      return (rows[0]?.value as string | undefined) ?? null
    },
    async list(profileId) {
      const rows = await sql`
        SELECT s.id, s.updated_at, t.user_text FROM agent_sessions s
        JOIN agent_turns t ON t.session_id = s.id AND t.turn_index = 0
        WHERE s.profile_id = ${profileId} ORDER BY s.updated_at DESC LIMIT 50`
      return rows.map((r) => ({ id: String(r.id), title: titleOf(r.user_text), updatedAt: new Date(r.updated_at).toISOString() }))
    },
    async messages(sessionId, profileId) {
      if (!UUID.test(sessionId)) return null
      const [sessions, turns] = await sql.transaction((tx) => [
        tx`SELECT 1 FROM agent_sessions WHERE id = ${sessionId} AND profile_id = ${profileId}`,
        tx`SELECT user_text, reply FROM agent_turns WHERE session_id = ${sessionId} ORDER BY turn_index`
      ])
      if (!sessions![0]) return null
      return turns!.map((t) => ({ userText: t.user_text, reply: t.reply }))
    },
    async remove(sessionId, profileId) {
      if (!UUID.test(sessionId)) return false
      const rows = await sql`DELETE FROM agent_sessions WHERE id = ${sessionId} AND profile_id = ${profileId} RETURNING id`
      return rows.length > 0
    }
  }
}
