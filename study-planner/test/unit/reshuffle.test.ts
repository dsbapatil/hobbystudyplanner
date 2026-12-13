import { beforeEach, describe, expect, it } from 'vitest'
import { autoParkMoves, buildReshuffleOptions, reshuffleTargets, validateMoves } from '../../shared/utils/reshuffle'
import { exam, item, resetIds, snap } from './helpers'

beforeEach(resetIds)
const YESTERDAY = '2026-12-13'

describe('autoParkMoves', () => {
  it('parks overdue homework and next-day prep only', () => {
    const hw = item({ scheduledDate: YESTERDAY })
    const prep = item({ scheduledDate: YESTERDAY, category: 'next_day_prep' })
    const ep = item({ scheduledDate: YESTERDAY, category: 'exam_prep', examId: 1 })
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
    const ep = item({ scheduledDate: YESTERDAY, category: 'exam_prep', examId: 1 })
    const hw = item({ scheduledDate: YESTERDAY })
    expect(reshuffleTargets(snap({ exams: [exam()], items: [ep, hw] }))).toEqual([ep])
  })
  it('also includes pending exam prep scheduled on or after its exam date (e.g. exam moved earlier)', () => {
    const movedExam = exam({ id: 1, examDate: '2026-12-17' })
    const before = item({ scheduledDate: '2026-12-16', category: 'exam_prep', examId: 1 })
    const onExamDay = item({ scheduledDate: '2026-12-17', category: 'exam_prep', examId: 1 })
    const afterExam = item({ scheduledDate: '2026-12-18', category: 'exam_prep', examId: 1 })
    const doneAfter = item({ scheduledDate: '2026-12-18', category: 'exam_prep', examId: 1, status: 'done' })
    expect(reshuffleTargets(snap({ exams: [movedExam], items: [before, onExamDay, afterExam, doneAfter] }))).toEqual([onExamDay, afterExam])
  })
})

describe('buildReshuffleOptions', () => {
  it('returns fill_next, spread and park with UiText keys', () => {
    const exams = [exam({ examDate: '2026-12-22' })]
    const items = [1, 2, 3].map((n) => item({ scheduledDate: YESTERDAY, category: 'exam_prep', examId: 1, topicOrSection: `T${n}` }))
    const opts = buildReshuffleOptions(snap({ exams, items }))
    expect(opts.map((o) => o.strategy)).toEqual(['fill_next', 'spread', 'park'])
    expect(opts[0]!.title).toEqual({ key: 'reshuffle.fillNext.title' })
    expect(opts[0]!.description).toEqual({ key: 'reshuffle.fillNext.desc', params: { lastDate: '2026-12-14', placed: 3, total: 3 } })
    expect(opts[0]!.moves.map((m) => m.newDate)).toEqual(['2026-12-14', '2026-12-14', '2026-12-14'])
    expect(opts[1]!.moves.map((m) => m.newDate)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16'])
    expect(opts[2]!.moves.every((m) => m.newStatus === 'spillover' && m.newDate === undefined)).toBe(true)
  })
  it('drops spread when identical to fill_next', () => {
    const items = [item({ scheduledDate: YESTERDAY, category: 'exam_prep', examId: 1 })]
    const opts = buildReshuffleOptions(snap({ exams: [exam()], items }))
    expect(opts.map((o) => o.strategy)).toEqual(['fill_next', 'park'])
  })
  it('parks items that do not fit before the exam', () => {
    const items = [1, 2].map(() => item({ scheduledDate: YESTERDAY, category: 'exam_prep', examId: 1 }))
    // Exam tomorrow: only today (3 slots) is available, and 2 slots are taken already.
    const busy = [item({ category: 'homework' }), item({ category: 'homework' })]
    const opts = buildReshuffleOptions(snap({ exams: [exam({ examDate: '2026-12-15' })], items: [...items, ...busy] }))
    const fill = opts[0]!
    expect(fill.moves[0]).toEqual({ itemId: items[0]!.id, newDate: '2026-12-14', newStatus: 'pending' })
    expect(fill.moves[1]).toEqual({ itemId: items[1]!.id, newStatus: 'spillover' })
    expect(fill.unplacedItemIds).toEqual([items[1]!.id])
    expect(fill.description).toMatchObject({ params: { placed: 1, total: 2 } })
  })
  it('only offers park when nothing fits at all', () => {
    const items = [item({ scheduledDate: YESTERDAY, category: 'exam_prep', examId: 1 })]
    const opts = buildReshuffleOptions(snap({ exams: [exam({ examDate: '2026-12-14' })], items }))
    expect(opts.map((o) => o.strategy)).toEqual(['park'])
  })
  it('ignores homework and prep, also when passed via itemIds', () => {
    const hw = item({ scheduledDate: YESTERDAY })
    const prep = item({ scheduledDate: YESTERDAY, category: 'next_day_prep' })
    const ep = item({ category: 'exam_prep', examId: 1 })
    const s = snap({ exams: [exam()], items: [hw, prep, ep] })
    expect(buildReshuffleOptions(s)).toEqual([])
    const opts = buildReshuffleOptions(s, { itemIds: [hw.id, prep.id, ep.id], from: '2026-12-15' })
    expect(opts.at(-1)!.moves.map((m) => m.itemId)).toEqual([ep.id])
    expect(opts[0]!.moves[0]!.newDate).toBe('2026-12-15')
  })
  it('orders by nearest exam, then id', () => {
    const exams = [exam({ id: 1, examDate: '2026-12-30' }), exam({ id: 2, examDate: '2026-12-18' })]
    const a = item({ scheduledDate: YESTERDAY, category: 'exam_prep', examId: 1 })
    const b = item({ scheduledDate: YESTERDAY, category: 'exam_prep', examId: 2 })
    const opts = buildReshuffleOptions(snap({ exams, items: [a, b] }))
    expect(opts[0]!.moves.map((m) => m.itemId)).toEqual([b.id, a.id])
  })
})

describe('validateMoves', () => {
  it('shares free slots between moves, first come first served', () => {
    const ex = exam({ examDate: '2026-12-20' })
    const filler = [item({ scheduledDate: '2026-12-15' }), item({ scheduledDate: '2026-12-15' })]
    const a = item({ scheduledDate: YESTERDAY, category: 'exam_prep', examId: 1 })
    const b = item({ scheduledDate: YESTERDAY, category: 'exam_prep', examId: 1 })
    const r = validateMoves(
      [{ itemId: a.id, newDate: '2026-12-15', newStatus: 'pending' }, { itemId: b.id, newDate: '2026-12-15', newStatus: 'pending' }],
      snap({ exams: [ex], items: [...filler, a, b] })
    )
    expect(r.valid.map((m) => m.itemId)).toEqual([a.id])
    expect(r.invalid[0]!.reason).toMatchObject({ key: 'error.day_full' })
  })
  it('rejects unknown items and bad targets, allows parking', () => {
    const hw = item({ scheduledDate: TODAY_ })
    const r = validateMoves(
      [{ itemId: 999, newStatus: 'pending' }, { itemId: hw.id, newDate: '2026-12-15', newStatus: 'pending' }, { itemId: hw.id, newStatus: 'spillover' }],
      snap({ items: [hw] })
    )
    expect(r.invalid.map((i) => (i.reason as any).key)).toEqual(['error.unknown_item', 'error.homework_fixed'])
    expect(r.valid).toHaveLength(1)
  })
})
const TODAY_ = '2026-12-14'
