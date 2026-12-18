import { beforeEach, describe, expect, it } from 'vitest'
import { autoParkMoves, reshuffleTargets } from '../../shared/utils/reshuffle'
import { exam, item, resetIds, snap } from './helpers'

beforeEach(resetIds)
const YESTERDAY = '2026-12-13'

describe('autoParkMoves', () => {
  it('parks overdue homework and next-day prep only', () => {
    const hw = item({ scheduledDate: YESTERDAY })
    const prep = item({ scheduledDate: YESTERDAY, category: 'next_day_prep' })
    const ep = item({ scheduledDate: YESTERDAY, kind: 'exam_prep', examId: 1 })
    const todayHw = item()
    const done = item({ scheduledDate: YESTERDAY, status: 'done' })
    const moves = autoParkMoves(snap({ exams: [exam()], items: [hw, prep, ep, todayHw, done] }))
    expect(moves).toEqual([
      { itemId: hw.id, newStatus: 'spillover' },
      { itemId: prep.id, newStatus: 'spillover' }
    ])
  })
})

describe('reshuffleTargets', () => {
  it('returns overdue exam prep only', () => {
    const ep = item({ scheduledDate: YESTERDAY, kind: 'exam_prep', examId: 1 })
    const hw = item({ scheduledDate: YESTERDAY })
    expect(reshuffleTargets(snap({ exams: [exam()], items: [ep, hw] }))).toEqual([ep])
  })
  it('also includes pending exam prep scheduled on or after its exam date (e.g. exam moved earlier)', () => {
    const movedExam = exam({ id: 1, examDate: '2026-12-17' })
    const before = item({ scheduledDate: '2026-12-16', kind: 'exam_prep', examId: 1 })
    const onExamDay = item({ scheduledDate: '2026-12-17', kind: 'exam_prep', examId: 1 })
    const afterExam = item({ scheduledDate: '2026-12-18', kind: 'exam_prep', examId: 1 })
    const doneAfter = item({ scheduledDate: '2026-12-18', kind: 'exam_prep', examId: 1, status: 'done' })
    expect(reshuffleTargets(snap({ exams: [movedExam], items: [before, onExamDay, afterExam, doneAfter] }))).toEqual([onExamDay, afterExam])
  })
})
