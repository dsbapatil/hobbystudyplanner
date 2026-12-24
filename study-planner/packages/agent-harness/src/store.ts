import { randomUUID } from 'node:crypto'
import type { Content } from '@google/genai'
import { emptyState, type SessionState } from './memory.ts'
import type { OwnerId } from './tools.ts'

export interface StoredTurn {
  index: number
  userText: string
  /** The answer as the user saw it. */
  reply: string
  /** The turn as it is replayed to the model. */
  contents: Content[]
}

export interface Turn extends StoredTurn {
  /** Everything read_tool_result may be asked for later, by key: longer tool results and long messages. */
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
  create(profileId: OwnerId): Promise<Session>
  /** null when the session does not exist or belongs to another profile. */
  load(sessionId: string, profileId: OwnerId): Promise<Session | null>
  /** Saves the turn and the new state together. Fails if that turn index is already taken. */
  saveTurn(sessionId: string, turn: Turn, state: SessionState): Promise<void>
  /** Only call with a sessionId that came out of create() or load(). */
  toolResult(sessionId: string, key: string): Promise<string | null>
  /** Sessions with at least one turn, newest first. */
  list(profileId: OwnerId): Promise<SessionInfo[]>
  /** What was said, for showing a chat again. null when not found. */
  messages(sessionId: string, profileId: OwnerId): Promise<Array<{ userText: string; reply: string }> | null>
  remove(sessionId: string, profileId: OwnerId): Promise<boolean>
  /** Debug logging, only called when a message is sent with `debug: true`. */
  log(sessionId: string, entry: LogEntry): Promise<void>
}

export const freshSession = (id: string): Session => ({ id, state: emptyState(), turns: [], nextTurn: 0 })
export const titleOf = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 80)

/** For tests and quick experiments. Gone when the process exits. */
export function memoryStore(): AgentStore & { logs: LogEntry[] } {
  const logs: LogEntry[] = []
  const sessions = new Map<string, { profileId: OwnerId; state: SessionState; turns: Turn[]; updatedAt: string }>()
  const own = (id: string, profileId: OwnerId) => {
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
      return freshSession(id)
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
