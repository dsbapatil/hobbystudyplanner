import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import type {
  CalendarDayOverride,
  DayType,
  Exam,
  ItemCategory,
  ItemStatus,
  IsoDate,
  Locale,
  ScheduleSnapshot,
  StudentProfile,
  StudyItem
} from '#shared/types/planner'

type Sql = NeonQueryFunction<false, false>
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
  notes: r.notes ?? ''
})

export const mapProfile = (r: Row): StudentProfile => ({
  name: r.name,
  schoolYear: r.school_year ?? '',
  locale: r.locale as Locale,
  subjects: r.subjects ?? [],
  notes: r.notes ?? ''
})

export async function loadSnapshot(today: IsoDate): Promise<ScheduleSnapshot> {
  const sql = useDb()
  const [days, exams, items] = await Promise.all([
    sql`SELECT date::text AS date, day_type, max_slots FROM calendar_days ORDER BY date`,
    sql`SELECT id, subject, title, exam_date::text AS exam_date, color FROM exams ORDER BY exam_date, id`,
    sql`SELECT id, scheduled_date::text AS scheduled_date, subject, category, topic_or_section, status, exam_id, notes
        FROM study_items ORDER BY scheduled_date, id`
  ])
  return { today, overrides: days.map(mapDay), exams: exams.map(mapExam), items: items.map(mapItem) }
}

export async function loadProfile(): Promise<StudentProfile | null> {
  const rows = await useDb()`SELECT name, school_year, locale, subjects, notes FROM student_profile WHERE id = 1`
  return rows[0] ? mapProfile(rows[0]) : null
}

/** Re-reads one item (dates cast to text). */
export async function loadItem(id: number): Promise<StudyItem | null> {
  const rows = await useDb()`SELECT id, scheduled_date::text AS scheduled_date, subject, category, topic_or_section, status, exam_id, notes
    FROM study_items WHERE id = ${id}`
  return rows[0] ? mapItem(rows[0]) : null
}
