import type { Locale, StudentProfile, StudentSettings } from '#shared/types/planner'
import { renameSubjectInList } from '#shared/utils/changes'
import { deleteMemory, loadMemories, loadProfile, mapProfile, useDb } from '../utils/db'
import { hashPin } from '../utils/pin'
import { renameSubjectQueries, syncTopicQueries } from '../utils/mutations'

export type ServiceResult<T> = { ok: true; data: T } | { ok: false; error: string; index?: number }

export async function getStudent(profileId: number): Promise<ServiceResult<StudentProfile | null>> {
  return { ok: true, data: await loadProfile(profileId) }
}

export async function updateStudent(
  profileId: number,
  input: {
    name: string
    schoolYear: string
    locale: Locale
    subjects: string[]
    vocabLanguages: string[]
    notes: string
    settings?: StudentSettings
  }
): Promise<ServiceResult<StudentProfile>> {
  const settingsJson = JSON.stringify(input.settings ?? {})
  const [rows, memories] = await Promise.all([
    useDb()`
      UPDATE student_profile
      SET name = ${input.name}, school_year = ${input.schoolYear}, locale = ${input.locale},
          subjects = ${input.subjects}::text[], vocab_languages = ${input.vocabLanguages}::text[],
          notes = ${input.notes}, settings = ${settingsJson}::jsonb
      WHERE id = ${profileId}
      RETURNING name, school_year, locale, subjects, vocab_languages, notes, settings`,
    loadMemories(profileId)
  ])
  if (rows.length === 0) return { ok: false, error: 'pin_required' }
  return { ok: true, data: mapProfile(rows[0]!, memories) }
}

export async function renameStudentSubject(
  profileId: number,
  from: string,
  to: string
): Promise<ServiceResult<{ subjects: string[]; examCount: number; itemCount: number }>> {
  const profile = await loadProfile(profileId)
  const subjects = profile ? renameSubjectInList(profile.subjects, from, to) : undefined
  const [, exams, items] = await useDb().transaction((txn) => [
    ...renameSubjectQueries(txn, profileId, from, to, subjects),
    ...syncTopicQueries(txn, profileId)
  ])
  const known = (profile?.subjects ?? []).some((s) => s.toLowerCase() === from.toLowerCase())
  if (!known && exams!.length === 0 && items!.length === 0) return { ok: false, error: 'subject_not_found' }
  return { ok: true, data: { subjects: subjects ?? [], examCount: exams!.length, itemCount: items!.length } }
}

export async function forgetStudentMemory(profileId: number, id: number): Promise<ServiceResult<{ deleted: true }>> {
  const removed = await deleteMemory(profileId, id)
  return removed ? { ok: true, data: { deleted: true } } : { ok: false, error: 'not_found' }
}

export interface ProfileRef {
  id: number
  name: string
}

export async function listProfiles(): Promise<ServiceResult<ProfileRef[]>> {
  const rows = await useDb()`SELECT id, name FROM student_profile ORDER BY id`
  return { ok: true, data: rows.map((r) => ({ id: Number(r.id), name: r.name as string })) }
}

export async function getProfileRef(profileId: number): Promise<ServiceResult<ProfileRef>> {
  const rows = await useDb()`SELECT id, name FROM student_profile WHERE id = ${profileId}`
  if (rows.length === 0) return { ok: false, error: 'pin_required' }
  return { ok: true, data: { id: Number(rows[0]!.id), name: rows[0]!.name as string } }
}

export async function createStudent(name: string, pin: string): Promise<ServiceResult<ProfileRef>> {
  const rows = await useDb()`
    INSERT INTO student_profile (name, locale, subjects, pin_hash)
    VALUES (${name}, 'en', '{}'::text[], ${hashPin(pin)})
    RETURNING id, name`
  return { ok: true, data: { id: Number(rows[0]!.id), name: rows[0]!.name as string } }
}

export async function setStudentPin(profileId: number, newPin: string): Promise<ServiceResult<{ changed: true }>> {
  await useDb()`UPDATE student_profile SET pin_hash = ${hashPin(newPin)} WHERE id = ${profileId}`
  return { ok: true, data: { changed: true } }
}
