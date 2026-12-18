import type { MemoryCategory, StudentMemory, StudentSettings } from '#shared/types/planner'
import { useDb } from '../utils/db'

type Row = Record<string, any>

export type PersistMemoryOp =
  | { kind: 'save'; category: MemoryCategory; content: string; replacesId?: number; settings?: StudentSettings }
  | { kind: 'forget'; id: number }

export const mapMemory = (r: Row): StudentMemory => ({
  id: Number(r.id),
  category: r.category as MemoryCategory,
  content: r.content
})

export async function loadMemories(profileId: number): Promise<StudentMemory[]> {
  const rows = await useDb()`SELECT id, category, content FROM student_memories WHERE profile_id = ${profileId} ORDER BY id`
  return rows.map(mapMemory)
}

export async function listMemories(profileId: number): Promise<StudentMemory[]> {
  return loadMemories(profileId)
}

export async function forgetMemory(profileId: number, id: number): Promise<boolean> {
  const rows = await useDb()`DELETE FROM student_memories WHERE id = ${id} AND profile_id = ${profileId} RETURNING id`
  return rows.length > 0
}

export async function persistMemoryOps(
  profileId: number,
  ops: PersistMemoryOp[]
): Promise<{ settingsUpdated: boolean }> {
  if (ops.length === 0) return { settingsUpdated: false }
  const sql = useDb()
  let settingsUpdated = false
  for (const op of ops) {
    if (op.kind === 'forget') {
      await sql`DELETE FROM student_memories WHERE id = ${op.id} AND profile_id = ${profileId}`
      continue
    }
    if (op.replacesId != null) {
      const updated = await sql`
        UPDATE student_memories SET category = ${op.category}, content = ${op.content}, updated_at = NOW()
        WHERE id = ${op.replacesId} AND profile_id = ${profileId}
        RETURNING id`
      if (updated.length === 0) {
        await sql`INSERT INTO student_memories (profile_id, category, content) VALUES (${profileId}, ${op.category}, ${op.content})`
      }
    } else {
      const existing = await sql`SELECT id FROM student_memories WHERE profile_id = ${profileId} AND lower(content) = lower(${op.content}) LIMIT 1`
      if (existing.length > 0) {
        await sql`UPDATE student_memories SET category = ${op.category}, content = ${op.content}, updated_at = NOW() WHERE id = ${existing[0]!.id} AND profile_id = ${profileId}`
      } else {
        await sql`INSERT INTO student_memories (profile_id, category, content) VALUES (${profileId}, ${op.category}, ${op.content})`
      }
    }
    if (op.settings && Object.keys(op.settings).length > 0) {
      await sql`
        UPDATE student_profile
        SET settings = COALESCE(settings, '{}'::jsonb) || ${JSON.stringify(op.settings)}::jsonb
        WHERE id = ${profileId}`
      settingsUpdated = true
    }
  }
  return { settingsUpdated }
}
