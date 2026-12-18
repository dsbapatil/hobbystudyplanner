import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import type {
  CalendarDayOverride,
  DayType,
  Exam,
  ItemStatus,
  IsoDate,
  Locale,
  MemoryCategory,
  ScheduleSnapshot,
  StudentMemory,
  StudentProfile,
  StudentSettings,
  StudyItem,
  StudySession,
  TaskKind,
  Topic
} from '#shared/types/planner'
import { defaultTasks } from '#shared/utils/default-tasks'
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
  session: (r.session ?? 'normal') as StudySession,
  ...(r.remark ? { remark: r.remark } : {})
})

export const mapTopic = (r: Row): Topic => ({
  id: Number(r.id),
  subject: r.subject,
  name: r.name,
  studyNote: r.study_note ?? ''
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
  kind: r.kind as TaskKind,
  language: r.language ?? null,
  topicOrSection: r.topic_or_section,
  topicId: r.topic_id == null ? null : Number(r.topic_id),
  status: r.status as ItemStatus,
  examId: r.exam_id == null ? null : Number(r.exam_id),
  description: r.description ?? '',
  notes: r.notes ?? '',
  estMinutes: r.est_minutes == null ? DEFAULT_ITEM_MINUTES : Number(r.est_minutes)
})

const MINUTE_SETTING_KEYS = [
  'homeworkMinutes',
  'vocabMinutes',
  'topicMinutes',
  'revisionMinutes',
  'schoolSessionMinutes',
  'weekendSessionMinutes',
  'extendedSessionMinutes',
  'revisionDayMinutes',
  'maxSessionMinutes'
] as const

export function parseSettings(raw: unknown): StudentSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const src = raw as Record<string, unknown>
  const out: StudentSettings = {}
  for (const key of MINUTE_SETTING_KEYS) {
    const val = src[key]
    if (typeof val === 'number' && Number.isInteger(val) && val >= 15 && val <= 240) {
      out[key] = val
    }
  }
  if (typeof src.oneSubjectPerDay === 'boolean') out.oneSubjectPerDay = src.oneSubjectPerDay
  return Object.keys(out).length > 0 ? out : undefined
}

export const mapMemory = (r: Row): StudentMemory => ({
  id: Number(r.id),
  category: r.category as MemoryCategory,
  content: r.content
})

export const mapProfile = (r: Row, memories: StudentMemory[] = []): StudentProfile => {
  const settings = parseSettings(r.settings)
  return {
    name: r.name,
    schoolYear: r.school_year ?? '',
    locale: r.locale as Locale,
    subjects: r.subjects ?? [],
    vocabLanguages: r.vocab_languages ?? [],
    notes: r.notes ?? '',
    ...(settings ? { settings } : {}),
    memories
  }
}

export async function loadSnapshot(profileId: number, today: IsoDate): Promise<ScheduleSnapshot> {
  const sql = useDb()
  const [days, exams, topics, items, profileRows, commitments, rules] = await Promise.all([
    sql`SELECT date::text AS date, day_type, session, remark FROM calendar_days WHERE profile_id = ${profileId} ORDER BY date`,
    sql`SELECT id, subject, title, exam_date::text AS exam_date, color FROM exams WHERE profile_id = ${profileId} ORDER BY exam_date, id`,
    sql`SELECT id, subject, name, study_note FROM topics WHERE profile_id = ${profileId} ORDER BY subject, name`,
    sql`SELECT id, scheduled_date::text AS scheduled_date, subject, kind, language, topic_or_section, topic_id, status, exam_id, description, notes, est_minutes
        FROM study_items WHERE profile_id = ${profileId} ORDER BY scheduled_date, id`,
    sql`SELECT settings, vocab_languages FROM student_profile WHERE id = ${profileId}`,
    sql`SELECT id, name, minutes, weekday, date::text AS date FROM commitments WHERE profile_id = ${profileId} AND (date IS NULL OR date >= ${today}::date) ORDER BY id`,
    sql`SELECT id, action, condition, remark FROM agenda_rules WHERE profile_id = ${profileId} ORDER BY id`
  ])
  const settings = parseSettings(profileRows[0]?.settings)
  const vocabLanguages: string[] = profileRows[0]?.vocab_languages ?? []
  return {
    today,
    overrides: days.map(mapDay),
    exams: exams.map(mapExam),
    topics: topics.map(mapTopic),
    items: items.map(mapItem),
    vocabLanguages,
    commitments: commitments.map((r) => ({ id: Number(r.id), name: r.name, minutes: Number(r.minutes), weekday: r.weekday == null ? null : Number(r.weekday), date: (r.date as IsoDate | null) ?? null })),
    rules: rules.map((r) => ({ id: Number(r.id), action: r.action as 'never' | 'avoid' | 'prefer', condition: r.condition, remark: r.remark ?? '' })),
    ...(settings ? { settings } : {})
  }
}

/** Inserts any missing default homework and vocab tasks from today through the horizon (idempotent). */
export async function ensureDefaultTasks(profileId: number, snapshot: ScheduleSnapshot): Promise<number> {
  const missing = defaultTasks(snapshot)
  if (missing.length === 0) return 0
  const sql = useDb()
  // Lock per profile and skip dates that already have one, so two concurrent loads cannot insert duplicates.
  await sql.transaction((txn) => [
    txn`SELECT pg_advisory_xact_lock(${profileId})`,
    ...missing.map(
      (t) =>
        txn`INSERT INTO study_items (profile_id, scheduled_date, subject, kind, language, topic_or_section, status, exam_id, description, notes, est_minutes)
            SELECT ${profileId}, ${t.date}::date, ${t.subject}, ${t.kind}, ${t.language}, ${t.topicOrSection}, 'pending', NULL, '', '', ${t.estMinutes}
            WHERE NOT EXISTS (
              SELECT 1 FROM study_items WHERE profile_id = ${profileId} AND scheduled_date = ${t.date}::date AND kind = ${t.kind}
            )`
    )
  ])
  return missing.length
}

export async function loadMemories(profileId: number): Promise<StudentMemory[]> {
  const rows = await useDb()`SELECT id, category, content FROM student_memories WHERE profile_id = ${profileId} ORDER BY id`
  return rows.map(mapMemory)
}

export async function loadProfile(profileId: number): Promise<StudentProfile | null> {
  const sql = useDb()
  const [rows, memories] = await Promise.all([
    sql`SELECT name, school_year, locale, subjects, vocab_languages, notes, settings FROM student_profile WHERE id = ${profileId}`,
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
    | { kind: 'save'; category: MemoryCategory; content: string; replacesId?: number; settings?: StudentSettings }
    | { kind: 'forget'; id: number }
  >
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

