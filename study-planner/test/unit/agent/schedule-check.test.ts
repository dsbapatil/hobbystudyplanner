import { describe, expect, it } from 'vitest'
import { applyProposal, checkSchedule } from '../../../server/agent/evals/schedule'
import type { ProposedChange } from '../../../shared/types/planner'
import { exam, item, snap } from './../helpers'

const s = snap({
  exams: [exam({ id: 1, subject: 'Maths', examDate: '2026-12-22' })],
  items: [
    item({ id: 1, kind: 'homework', examId: null, scheduledDate: '2026-12-14' }),
    item({ id: 2, kind: 'exam_prep', examId: 1, subject: 'Maths', scheduledDate: '2026-12-14' }),
    item({ id: 3, kind: 'exam_prep', examId: 1, subject: 'Maths', scheduledDate: '2026-12-16' })
  ]
})

const changes = (...list: unknown[]) => ({
  reply: { replyText: 'x', intent: 'edit_plan' as const },
  proposedChanges: list as ProposedChange[]
})
const move = (itemId: number, scheduledDate: string) => ({ op: 'update_item', summary: '', itemId, patch: { scheduledDate } })

describe('schedule checker', () => {
  it('passes a move that does what was asked', () => {
    expect(checkSchedule(changes(move(2, '2026-12-18')), s, { items: [{ id: 2, date: '2026-12-18' }], onlyChanged: [2] })).toEqual([])
  })

  it('fails when the wish is not honoured or something else moved too', () => {
    const out = checkSchedule(changes(move(3, '2026-12-18')), s, { none: [{ subject: 'Maths', dates: ['2026-12-14'] }], onlyChanged: [2] }).join('|')
    expect(out).toMatch(/#2 .* is still planned on 2026-12-14/)
    expect(out).toMatch(/#3 .* changed but was not asked about/)
  })

  it('reports changes the API would refuse', () => {
    expect(checkSchedule(changes(move(1, '2026-12-15')), s).join('|')).toMatch(/refused: homework_window/)
  })

  it('judges a test that moves earlier with the knock-on moves of the engine', () => {
    const result = changes({ op: 'update_exam', summary: '', examId: 1, patch: { examDate: '2026-12-15' } })
    expect(checkSchedule(result, s)).toEqual([])
    const after = applyProposal(result, s)[0]!.after
    expect(after.items.filter((i) => i.examId === 1 && i.status === 'pending').every((i) => i.scheduledDate < '2026-12-15')).toBe(true)
  })

  it('lets homework move inside its window (Friday to the weekend) but not past it', () => {
    const fri = snap({ items: [item({ id: 1, kind: 'homework', examId: null, scheduledDate: '2026-12-18' })] })
    expect(checkSchedule(changes(move(1, '2026-12-19')), fri, { items: [{ id: 1, date: '2026-12-19' }] })).toEqual([])
    expect(checkSchedule(changes(move(1, '2026-12-21')), fri).join('|')).toMatch(/refused: homework_window/)
  })

  it('allows only the deletions the case expects', () => {
    const del = changes({ op: 'delete_item', summary: '', itemId: 3 })
    expect(checkSchedule(del, s).join('|')).toMatch(/#3 .* disappeared/)
    expect(checkSchedule(del, s, { deleted: [3] })).toEqual([])
  })

  it('requires a proposal unless the case allows none', () => {
    const chat = { reply: { replyText: 'x', intent: 'chat_only' as const } }
    expect(checkSchedule(chat, s, { onlyChanged: [] })).toEqual(['no schedule proposal was made'])
    expect(checkSchedule(chat, s, { allowNoProposal: true })).toEqual([])
    expect(checkSchedule(chat, s)).toEqual([])
  })

  it('checks activities and overfull days', () => {
    expect(checkSchedule(changes({ op: 'add_commitment', summary: '', commitment: { name: 'Swim', minutes: 60, weekday: 2, date: null } }), s, { commitments: [{ weekday: 2 }] })).toEqual([])
    const big = changes({ op: 'add_item', summary: '', item: { date: '2026-12-15', subject: 'Maths', kind: 'exam_prep', topicOrSection: 'all', examId: 1, estMinutes: 240 } })
    expect(checkSchedule(big, s, { maxLoadRatio: 0.5 }).join('|')).toMatch(/becomes too full/)
  })
})
