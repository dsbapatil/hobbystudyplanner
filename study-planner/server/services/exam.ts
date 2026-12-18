import { useDb } from '../utils/db'
import { deleteExamQueries } from '../utils/mutations'
import type { ServiceResult } from './student'

export async function deleteExam(profileId: number, examId: number): Promise<ServiceResult<{ deleted: true }>> {
  const [, deleted] = await useDb().transaction((txn) => deleteExamQueries(txn, profileId, examId))
  if (!deleted?.length) return { ok: false, error: 'not_found' }
  return { ok: true, data: { deleted: true } }
}
