import { beforeEach, describe, expect, it } from 'vitest'
import { distributeTopics, splitTopicsText } from '../../shared/utils/exam-plan'
import { item, resetIds, snap } from './helpers'

beforeEach(resetIds)
const mk = (examDate: string) => ({ subject: 'Biology', title: 'Ch 1-3', examDate })

describe('splitTopicsText', () => {
  it('splits lines, commas and semicolons and strips bullets', () => {
    expect(splitTopicsText('- Cells\n2. Plants\n* Genes, Evolution; Ecology\n\n')).toEqual(['Cells', 'Plants', 'Genes', 'Evolution', 'Ecology'])
  })
  it('keeps decimal numbers together', () => {
    expect(splitTopicsText('Section 1,5')).toEqual(['Section 1,5'])
  })
  it('keeps chapter/section numbers like 3.1, 3.5, 3.4 intact', () => {
    expect(splitTopicsText('3.1, 3.5, 3.4')).toEqual(['3.1', '3.5', '3.4'])
    expect(splitTopicsText('3.1 Linear equations\n3.5 Word problems')).toEqual(['3.1 Linear equations', '3.5 Word problems'])
  })
  it('returns empty for blank input', () => {
    expect(splitTopicsText('  \n ')).toEqual([])
  })
})

describe('distributeTopics', () => {
  it('spaces topics evenly over free days and never uses the exam day', () => {
    // Free days: Dec 14..20 (7 days). 3 topics -> evenly spread.
    const d = distributeTopics(['A', 'B', 'C'], mk('2026-12-21'), snap({ defaultSlots: { oneSubjectPerDay: 0 } }))
    expect(d.items.map((i) => i.scheduledDate)).toEqual(['2026-12-15', '2026-12-17', '2026-12-19'])
    expect(d.items.every((i) => i.scheduledDate! < '2026-12-21')).toBe(true)
  })
  it('does a second pass on the same days when topics outnumber days', () => {
    const d = distributeTopics(['A', 'B', 'C', 'D', 'E'], mk('2026-12-16'), snap())
    // Free days: 14, 15 -> first pass 2 topics, second pass 2, third pass 1.
    const dates = d.items.map((i) => i.scheduledDate)
    expect(dates.filter((x) => x === '2026-12-14').length).toBeGreaterThanOrEqual(2)
    expect(dates.filter((x) => x === '2026-12-15').length).toBeGreaterThanOrEqual(2)
    expect(dates.filter(Boolean)).toHaveLength(5)
    expect(dates).toEqual([...dates].sort())
  })
  it('has no item cap: 7 topics on 2 days all get a date, spread over the lighter days', () => {
    const d = distributeTopics(['A', 'B', 'C', 'D', 'E', 'F', 'G'], mk('2026-12-16'), snap())
    expect(d.items.every((i) => i.scheduledDate !== null)).toBe(true)
    expect(new Set(d.items.map((i) => i.scheduledDate))).toEqual(new Set(['2026-12-14', '2026-12-15']))
  })
  it('returns all null when the exam is today', () => {
    expect(distributeTopics(['A'], mk('2026-12-14'), snap()).items[0]!.scheduledDate).toBeNull()
  })
  it('prefers the lighter day when another day is loaded, and respects weekend rules', () => {
    const full = [1, 2, 3].map(() => item({ scheduledDate: '2026-12-14', category: 'homework' }))
    const d = distributeTopics(['A'], mk('2026-12-17'), snap({ items: full }))
    expect(d.items[0]!.scheduledDate).toBe('2026-12-15')
    // Weekend days are allowed for exam prep.
    const w = distributeTopics(['A'], mk('2026-12-20'), snap({ today: '2026-12-19' }))
    expect(w.items[0]!.scheduledDate).toBe('2026-12-19')
  })
})
