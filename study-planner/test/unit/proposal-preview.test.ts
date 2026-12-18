import { beforeEach, describe, expect, it } from 'vitest'
import type { ProposedChange } from '../../shared/types/planner'
import { buildProposalPreview } from '../../shared/utils/proposal-preview'
import { exam, item, resetIds, snap, TODAY } from './helpers'

const ex = exam({ examDate: '2026-12-21' })
const prep = (date: string, topicOrSection: string) => item({ kind: 'exam_prep', examId: 1, scheduledDate: date, topicOrSection })
const day = (p: NonNullable<ReturnType<typeof buildProposalPreview>>, date: string) => p.days.find((d) => d.date === date)!

beforeEach(resetIds)

describe('buildProposalPreview: the proposal as a calendar', () => {
  it('shows a move as away on the old day and here on the new day, with the day loads', () => {
    const s = snap({ exams: [ex], items: [prep(TODAY, 'Ch 1'), prep('2026-12-16', 'Ch 2')] })
    const change: ProposedChange = { op: 'update_item', summary: '', itemId: 1, patch: { scheduledDate: '2026-12-16' } }
    const p = buildProposalPreview([change], s)!
    expect(p.changedDates).toEqual([TODAY, '2026-12-16'])
    expect(day(p, TODAY).entries).toEqual([expect.objectContaining({ topic: 'Ch 1', mark: 'out', otherDate: '2026-12-16' })])
    expect(day(p, '2026-12-16').entries.map((e) => [e.topic, e.mark])).toEqual([['Ch 1', 'in'], ['Ch 2', 'same']])
    expect(day(p, '2026-12-16')).toMatchObject({ loadBefore: 40, loadAfter: 80 })
    // Runs to the end of the exam's week, so the kid sees how close the test is.
    expect(p.from).toBe(TODAY)
    expect(p.to).toBe('2026-12-27')
    expect(day(p, '2026-12-21').exams).toEqual([expect.objectContaining({ mark: 'same' })])
  })

  it('a re-planned exam scope keeps unchanged topics as "same" even though they get new ids', () => {
    const s = snap({ exams: [ex], items: [prep('2026-12-15', 'Ch 1')] })
    const change: ProposedChange = { op: 'set_exam_scope', summary: '', examId: 1, topics: ['Ch 1', 'Ch 2'] }
    const p = buildProposalPreview([change], s)!
    const all = p.days.flatMap((d) => d.entries.map((e) => [e.topic, e.mark]))
    expect(all).toContainEqual(['Ch 2', 'new'])
    expect(all).not.toContainEqual(['Ch 1', 'new'])
    expect(all).not.toContainEqual(['Ch 1', 'removed'])
  })

  it('marks a day that becomes a rest day', () => {
    const s = snap({ exams: [ex], items: [] })
    const p = buildProposalPreview([{ op: 'set_day', summary: '', startDate: '2026-12-15', endDate: '2026-12-15', dayType: 'rest' }], s)!
    expect(day(p, '2026-12-15')).toMatchObject({ changed: true, dayType: 'rest', dayTypeBefore: 'school', budget: 0 })
  })

  it('is null when the changes do not apply', () => {
    expect(buildProposalPreview([{ op: 'delete_item', summary: '', itemId: 99 }], snap())).toBeNull()
  })
})
