import type { Exam, IsoDate } from '#shared/types/planner'
import { isOverdue } from '#shared/utils/rules'
import { loadSnapshot, useDb } from '../utils/db'
import { deleteExamQueries } from '../utils/mutations'
import { saveDirect } from './direct'
import type { ServiceResult } from './student'

export interface ExamWithProgress extends Exam {
  progress: { total: number; done: number; pending: number; spillover: number; overdue: number }
}

export async function listExams(profileId: number, today: IsoDate): Promise<ServiceResult<ExamWithProgress[]>> {
  const snapshot = await loadSnapshot(profileId, today)
  const exams = [...snapshot.exams]
    .sort((a, b) => a.examDate.localeCompare(b.examDate))
    .map((e) => {
      const prep = snapshot.items.filter((i) => i.examId === e.id && (i.kind === 'exam_prep' || i.kind === 'revision'))
      return {
        ...e,
        progress: {
          total: prep.length,
          done: prep.filter((i) => i.status === 'done').length,
          pending: prep.filter((i) => i.status === 'pending').length,
          spillover: prep.filter((i) => i.status === 'spillover').length,
          overdue: prep.filter((i) => isOverdue(i, today)).length
        }
      }
    })
  return { ok: true, data: exams }
}

export async function deleteExam(profileId: number, examId: number): Promise<ServiceResult<{ deleted: true }>> {
  const [, deleted] = await useDb().transaction((txn) => deleteExamQueries(txn, profileId, examId))
  if (!deleted?.length) return { ok: false, error: 'not_found' }
  return { ok: true, data: { deleted: true } }
}

/** Title, subject or color. A new exam date goes through the engine, because prep has to move. */
export const updateExam = (profileId: number, today: IsoDate, examId: number, patch: { title?: string; subject?: string; color?: string }) =>
  saveDirect(profileId, today, [{ op: 'update_exam', examId, patch }])
