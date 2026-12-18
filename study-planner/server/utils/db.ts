import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import { WEEKDAY_KEYS } from '#shared/types/planner'
import type {
  CalendarDayOverride,
  DayType,
  DefaultSlots,
  Exam,
  ItemCategory,
  ItemStatus,
  IsoDate,
  Locale,
  MemoryCategory,
  ScheduleSnapshot,
  StudentMemory,
  StudentProfile,
  StudyItem
} from '#shared/types/planner'
import { DEFAULT_ITEM_MINUTES } from '#shared/utils/workload'

export type Sql = NeonQueryFunction<false, false>
let cached: { url: string; sql: Sql } | null = null

/** HTTP Neon client. NOTE: DATE columns must be cast `::text` in every query (driver returns JS Date otherwise). */
export function useDb(): Sql {
  const { databaseUrl } = serverConfig()
  if (!databaseUrl) throw new Error('DATABASE_URL is not configured')
  if (!cached || cached.url !== databaseUrl) cached = { url: databaseUrl, sql: neon(databaseUrl) as Sql }
  return cached.sql
}

type Row = Record<string, any>

export const mapDay = (r: Row): CalendarDayOverride => ({
  date: r.date as IsoDate,
  dayType: r.day_type as DayType,
  maxSlots: Number(r.max_slots)
})

export const mapExam = (r: Row): Exam => ({
  id: Number(r.id),
  subject: r.subject,
  title: r.title,
  examDate: r.exam_date as IsoDate,
  color: r.color
})

export const mapItem = (r: Row): StudyItem => ({
  id: Number(r.id),
  scheduledDate: r.scheduled_date as IsoDate,
  subject: r.subject,
  category: r.category as ItemCategory,
  topicOrSection: r.topic_or_section,
  status: r.status as ItemStatus,
  examId: r.exam_id == null ? null : Number(r.exam_id),
  notes: r.notes ?? '',
  estMinutes: r.est_minutes == null ? DEFAULT_ITEM_MINUTES : Number(r.est_minutes),
  pinned: r.pinned === true
})

export function parseDefaultSlots(raw: unknown): DefaultSlots | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const src = raw as Record<string, unknown>
  const out: DefaultSlots = {}
  for (const key of ['school', 'weekend', 'vacation', ...WEEKDAY_KEYS] as const) {
    const val = src[key]
    if (typeof val === 'number' && Number.isInteger(val) && val >= 0 && val <= 20) {
      out[key] = val
    }
  }
  const revision = src.revisionMinutes
  if (typeof revision === 'number' && Number.isInteger(revision) && revision >= 30 && revision <= 240) out.revisionMinutes = revision
  if (src.oneSubjectPerDay === 0 || src.oneSubjectPerDay === 1) out.oneSubjectPerDay = src.oneSubjectPerDay
  return Object.keys(out).length > 0 ? out : undefined
}

export const mapMemory = (r: Row): StudentMemory => ({
  id: Number(r.id),
  category: r.category as MemoryCategory,
  content: r.content
})

export const mapProfile = (r: Row, memories: StudentMemory[] = []): StudentProfile => {
  const defaultSlots = parseDefaultSlots(r.default_slots)
  return {
    name: r.name,
    schoolYear: r.school_year ?? '',
    locale: r.locale as Locale,
    subjects: r.subjects ?? [],
    notes: r.notes ?? '',
    ...(defaultSlots ? { defaultSlots } : {}),
    memories
  }
}

export async function loadSnapshot(profileId: number, today: IsoDate): Promise<ScheduleSnapshot> {
  const sql = useDb()
  const [days, exams, items, profileRows, commitments, rules] = await Promise.all([
    sql`SELECT date::text AS date, day_type, max_slots FROM calendar_days WHERE profile_id = ${profileId} ORDER BY date`,
    sql`SELECT id, subject, title, exam_date::text AS exam_date, color FROM exams WHERE profile_id = ${profileId} ORDER BY exam_date, id`,
    sql`SELECT id, scheduled_date::text AS scheduled_date, subject, category, topic_or_section, status, exam_id, notes, est_minutes, pinned
        FROM study_items WHERE profile_id = ${profileId} ORDER BY scheduled_date, id`,
    sql`SELECT default_slots FROM student_profile WHERE id = ${profileId}`,
    sql`SELECT id, name, minutes, weekday, date::text AS date FROM commitments WHERE profile_id = ${profileId} AND (date IS NULL OR date >= ${today}::date) ORDER BY id`,
    sql`SELECT id, action, condition, remark FROM agenda_rules WHERE profile_id = ${profileId} ORDER BY id`
  ])
  const defaultSlots = parseDefaultSlots(profileRows[0]?.default_slots)
  return {
    today,
    overrides: days.map(mapDay),
    exams: exams.map(mapExam),
    items: items.map(mapItem),
    commitments: commitments.map((r) => ({ id: Number(r.id), name: r.name, minutes: Number(r.minutes), weekday: r.weekday == null ? null : Number(r.weekday), date: (r.date as IsoDate | null) ?? null })),
    rules: rules.map((r) => ({ id: Number(r.id), action: r.action as 'never' | 'avoid' | 'prefer', condition: r.condition, remark: r.remark ?? '' })),
    ...(defaultSlots ? { defaultSlots } : {})
  }
}

export async function loadMemories(profileId: number): Promise<StudentMemory[]> {
  const rows = await useDb()`SELECT id, category, content FROM student_memories WHERE profile_id = ${profileId} ORDER BY id`
  return rows.map(mapMemory)
}

export async function loadProfile(profileId: number): Promise<StudentProfile | null> {
  const sql = useDb()
  const [rows, memories] = await Promise.all([
    sql`SELECT name, school_year, locale, subjects, notes, default_slots FROM student_profile WHERE id = ${profileId}`,
    loadMemories(profileId)
  ])
  return rows[0] ? mapProfile(rows[0], memories) : null
}

export async function deleteMemory(profileId: number, id: number): Promise<boolean> {
  const rows = await useDb()`DELETE FROM student_memories WHERE id = ${id} AND profile_id = ${profileId} RETURNING id`
  return rows.length > 0
}

export async function persistMemoryOps(
  profileId: number,
  ops: Array<
    | { kind: 'save'; category: MemoryCategory; content: string; replacesId?: number; defaultSlots?: DefaultSlots }
    | { kind: 'forget'; id: number }
  >
): Promise<{ defaultSlotsUpdated: boolean }> {
  if (ops.length === 0) return { defaultSlotsUpdated: false }
  const sql = useDb()
  let defaultSlotsUpdated = false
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
      // Avoid exact case-insensitive duplicates.
      const existing = await sql`SELECT id FROM student_memories WHERE profile_id = ${profileId} AND lower(content) = lower(${op.content}) LIMIT 1`
      if (existing.length > 0) {
        await sql`UPDATE student_memories SET category = ${op.category}, content = ${op.content}, updated_at = NOW() WHERE id = ${existing[0]!.id} AND profile_id = ${profileId}`
      } else {
        await sql`INSERT INTO student_memories (profile_id, category, content) VALUES (${profileId}, ${op.category}, ${op.content})`
      }
    }
    if (op.defaultSlots && Object.keys(op.defaultSlots).length > 0) {
      await sql`
        UPDATE student_profile
        SET default_slots = COALESCE(default_slots, '{}'::jsonb) || ${JSON.stringify(op.defaultSlots)}::jsonb
        WHERE id = ${profileId}`
      defaultSlotsUpdated = true
    }
  }
  return { defaultSlotsUpdated }
}

/** Re-reads one item (dates cast to text). */
export async function loadItem(profileId: number, id: number): Promise<StudyItem | null> {
  const rows = await useDb()`SELECT id, scheduled_date::text AS scheduled_date, subject, category, topic_or_section, status, exam_id, notes, est_minutes, pinned
    FROM study_items WHERE id = ${id} AND profile_id = ${profileId}`
  return rows[0] ? mapItem(rows[0]) : null
}
