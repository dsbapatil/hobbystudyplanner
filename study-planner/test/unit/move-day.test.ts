import { describe, expect, it } from 'vitest'
import { topicLines } from '../../shared/utils/exam-plan'
import { moveWindow, nextStudyDay, unfinishedToday } from '../../shared/utils/move-day'
import { dayOverride, exam, item, snap, TODAY } from './helpers'

const TUE = '2026-12-15'
const FRI = '2026-12-18'

describe('topicLines', () => {
  it('keeps section numbers and drops bullets and empty lines', () => {
    expect(topicLines('1.1 Linear relations\r\n3.1\n- Verb tener\n\n• 2. Cells')).toEqual(['1.1 Linear relations', '3.1', 'Verb tener', '2. Cells'])
  })
})

describe('moving a task by hand', () => {
  it('skips rest days for the next study day', () => {
    expect(nextStudyDay(TODAY, snap())).toBe(TUE)
    expect(nextStudyDay(TODAY, snap({ overrides: [dayOverride({ date: TUE, dayType: 'rest' })] }))).toBe('2026-12-16')
  })

  it('gives each kind of task its own window', () => {
    const monday = item()
    const friday = item({ scheduledDate: FRI })
    const prep = item({ kind: 'exam_prep', examId: 1 })
    const revision = item({ kind: 'revision', examId: 1, scheduledDate: '2026-12-20' })
    const vocab = item({ kind: 'vocab', subject: 'French', language: 'French' })
    const s = snap({ exams: [exam()], items: [monday, friday, prep, revision, vocab] })
    expect(moveWindow(monday, s)).toBeNull()
    expect(moveWindow(friday, s)).toEqual({ min: FRI, max: '2026-12-20' })
    expect(moveWindow(prep, s)).toEqual({ min: TODAY, max: '2026-12-20' })
    expect(moveWindow(revision, s)).toBeNull()
    expect(moveWindow(vocab, s)).toEqual({ min: TODAY, max: null })
  })
})

describe('unfinishedToday', () => {
  it('moves exam prep and leaves homework due tomorrow, vocab and done work', () => {
    const prep = item({ kind: 'exam_prep', examId: 1 })
    const s = snap({ exams: [exam()], items: [prep, item(), item({ kind: 'vocab' }), item({ kind: 'exam_prep', examId: 1, status: 'done' })] })
    expect(unfinishedToday(s)).toEqual({ date: TUE, move: [prep], homeworkStays: 1 })
  })

  it('moves Friday homework into the weekend', () => {
    const hw = item({ scheduledDate: FRI })
    expect(unfinishedToday(snap({ today: FRI, items: [hw] }))).toEqual({ date: '2026-12-19', move: [hw], homeworkStays: 0 })
  })

  it('leaves prep that would land on its exam day', () => {
    const prep = item({ kind: 'exam_prep', examId: 1 })
    expect(unfinishedToday(snap({ exams: [exam({ examDate: TUE })], items: [prep] }))).toMatchObject({ move: [], homeworkStays: 0 })
  })
})
