import { randomUUID } from 'node:crypto'
import type { NeonQueryFunction } from '@neondatabase/serverless'
import type { Content } from '@google/genai'
import { emptyState, type SessionState } from './memory'

export interface StoredTurn {
  index: number
  userText: string
  /** The answer as the user saw it. */
  reply: string
  /** The turn as it is replayed to the model. */
  contents: Content[]
}

export interface Turn extends StoredTurn {
  /** Full JSON of tool results that were paged, by key. */
  toolResults?: Record<string, string>
}

export interface Session {
  id: string
  state: SessionState
  /** Every turn that is not folded into `state.summary` yet, oldest first. */
  turns: StoredTurn[]
  /** Index the next turn will be saved under. */
  nextTurn: number
}

export interface LogEntry {
  turn: number
  step: number
  kind: 'request' | 'response' | 'tool' | 'error'
  data: unknown
}

export interface SessionInfo {
  id: string
  title: string
  updatedAt: string
}

/** Every method that takes a profileId only ever sees that profile's sessions. */
export interface AgentStore {
  create(profileId: number): Promise<Session>
  /** null when the session does not exist or belongs to another profile. */
  load(sessionId: string, profileId: number): Promise<Session | null>
  /** Saves the turn and the new state together. Fails if that turn index is already taken. */
  saveTurn(sessionId: string, turn: Turn, state: SessionState): Promise<void>
  /** Only call with a sessionId that came out of create() or load(). */
  toolResult(sessionId: string, key: string): Promise<string | null>
  /** Sessions with at least one turn, newest first. */
  list(profileId: number): Promise<SessionInfo[]>
  /** What was said, for showing a chat again. null when not found. */
  messages(sessionId: string, profileId: number): Promise<Array<{ userText: string; reply: string }> | null>
  remove(sessionId: string, profileId: number): Promise<boolean>
  /** Debug logging, only called when a message is sent with `debug: true`. */
  log(sessionId: string, entry: LogEntry): Promise<void>
}

const fresh = (id: string): Session => ({ id, state: emptyState(), turns: [], nextTurn: 0 })
const titleOf = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 80)

/** For tests and quick experiments. Gone when the process exits. */
export function memoryStore(): AgentStore & { logs: LogEntry[] } {
  const logs: LogEntry[] = []
  const sessions = new Map<string, { profileId: number; state: SessionState; turns: Turn[]; updatedAt: string }>()
  const own = (id: string, profileId: number) => {
    const s = sessions.get(id)
    return s?.profileId === profileId ? s : null
  }
  return {
    logs,
    async log(_sessionId, entry) {
      logs.push(structuredClone(entry))
    },
    async create(profileId) {
      const id = randomUUID()
      sessions.set(id, { profileId, state: emptyState(), turns: [], updatedAt: new Date().toISOString() })
      return fresh(id)
    },
    async load(sessionId, profileId) {
      const s = own(sessionId, profileId)
      if (!s) return null
      const turns = s.turns
        .filter((t) => t.index >= s.state.summarizedThrough)
        .map(({ index, userText, reply, contents }) => ({ index, userText, reply, contents }))
      return structuredClone({ id: sessionId, state: s.state, turns, nextTurn: s.turns.length })
    },
    async saveTurn(sessionId, turn, state) {
      const s = sessions.get(sessionId)
      if (!s) throw new Error('Session not found')
      if (turn.index !== s.turns.length) throw new Error('Turn already saved')
      s.turns.push(structuredClone(turn))
      s.state = structuredClone(state)
      s.updatedAt = new Date().toISOString()
    },
    async toolResult(sessionId, key) {
      for (const t of sessions.get(sessionId)?.turns ?? []) if (t.toolResults?.[key] !== undefined) return t.toolResults[key]!
      return null
    },
    async list(profileId) {
      return [...sessions.entries()]
        .filter(([, s]) => s.profileId === profileId && s.turns.length > 0)
        .map(([id, s]) => ({ id, title: titleOf(s.turns[0]!.userText), updatedAt: s.updatedAt }))
        .reverse()
    },
    async messages(sessionId, profileId) {
      return own(sessionId, profileId)?.turns.map(({ userText, reply }) => ({ userText, reply })) ?? null
    },
    async remove(sessionId, profileId) {
      return own(sessionId, profileId) ? sessions.delete(sessionId) : false
    }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Postgres on Neon. Tables: agent_sessions, agent_turns (server/db/schema.sql). */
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
      return fresh(String(rows![0]!.id))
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
        state: { ...emptyState(), ...(session.state as Partial<SessionState>) },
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
