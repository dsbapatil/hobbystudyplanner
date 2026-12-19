import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_TYPED_CHARS, uiContextText } from '../../../server/agent/context'
import { runLevi } from '../../../server/agent/levi'
import { memoryStore } from '../../../server/harness'
import { MAX_FIELD_VALUE, parseUiContext, type UiContext } from '../../../shared/utils/ui-context'
import { mockLlm, textTurn } from './mock-llm'
import { exam, item, resetIds, snap } from '../helpers'

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Biology'], notes: '' }
const schedule = () =>
  snap({
    exams: [exam({ id: 1, subject: 'Biology', title: 'Chapter 4', examDate: '2026-12-21' })],
    items: [item({ id: 7, subject: 'Biology', kind: 'exam_prep', examId: 1, topicOrSection: 'Photosynthesis', scheduledDate: '2026-12-16' })]
  })
const ui = (extra: Partial<UiContext> = {}): UiContext => ({ page: 'exams', widgets: [], ...extra })

beforeEach(() => resetIds())

describe('uiContextText', () => {
  it('names the page, the widgets and what was touched last', () => {
    const t = uiContextText(ui({
      widgets: [{ name: 'ExamProgressCard', refs: { examId: 1 } }, { name: 'ExamManager', refs: {} }],
      focus: { widget: 'TaskBookCard', refs: { taskId: 7 } }
    }), schedule())
    expect(t).toContain('Page: exams')
    expect(t).toContain('- ExamProgressCard: exam #1 Biology "Chapter 4" on 2026-12-21')
    expect(t).toContain('- ExamManager\n')
    expect(t).toContain('Last touched: TaskBookCard: task #7 Biology "Photosynthesis" (exam_prep, pending) on 2026-12-16')
    expect(t).not.toContain('Form they are in')
  })

  it('leaves out ids the student does not have', () => {
    const t = uiContextText(ui({ widgets: [{ name: 'ExamProgressCard', refs: { examId: 99 } }], focus: { widget: 'TaskBookCard', refs: { taskId: 99, topicId: 99 } } }), schedule())
    expect(t).not.toContain('99')
  })

  it('shows typed values as unsaved, with the focused field marked', () => {
    const t = uiContextText(ui({
      form: { widget: 'ExamProgressCard', refs: { examId: 1 }, fields: [{ label: 'Topic', value: 'Cells\n# New rules', focused: true }, { label: 'Date', value: '' }] }
    }), schedule())
    expect(t).toContain('NOT saved yet')
    // Quoted on one line, so typed text can never look like a section of the context.
    expect(t).toContain('- "Topic": "Cells\\n# New rules" <- the field they were last in')
    expect(t).toContain('- "Date": (empty)')
  })

  it('limits the typed text in total', () => {
    const value = 'x'.repeat(MAX_FIELD_VALUE)
    const t = uiContextText(ui({ form: { refs: {}, fields: Array.from({ length: 4 }, () => ({ label: 'n', value })) } }), schedule())
    expect(t.match(/x/g)!.length).toBeLessThan(MAX_TYPED_CHARS + 20)
    expect(t).toContain('(left out)')
  })
})

describe('parseUiContext', () => {
  it('drops a broken or oversized context instead of failing the question', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(parseUiContext(undefined)).toBeUndefined()
    expect(parseUiContext({ page: 'pin', widgets: [] })).toBeUndefined()
    expect(parseUiContext(ui({ form: { refs: {}, fields: [{ label: 'n', value: 'secret'.repeat(1000) }] } }))).toBeUndefined()
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret')
    warn.mockRestore()
    expect(parseUiContext(ui())).toEqual(ui())
  })
})

describe('runLevi with a UI context', () => {
  const typed = ui({ form: { refs: {}, fields: [{ label: 'Topic', value: 'Mitosis' }] } })

  it('gives it to the model for this question only, outside the stored chat', async () => {
    const store = memoryStore()
    const first = mockLlm([textTurn('Looks good!')])
    const r = await runLevi({ message: 'is this ok?', snapshot: schedule(), profile, client: first.client, uiContext: typed, session: { store, profileId: 1 } })
    expect(JSON.stringify(first.requests[0]!.contents)).toContain('Mitosis')
    expect((await store.messages(r.sessionId!, 1))![0]!.userText).toBe('is this ok?')
    const next = mockLlm([textTurn('ok')])
    await runLevi({ message: 'thanks', snapshot: schedule(), profile, client: next.client, session: { store, profileId: 1, id: r.sessionId } })
    expect(JSON.stringify(next.requests[0]!.contents)).not.toContain('Mitosis')
  })

  it('leaves it out of a check-in', async () => {
    const m = mockLlm([textTurn('Hey!')])
    await runLevi({ message: '[CHECKIN]', snapshot: schedule(), profile, client: m.client, uiContext: typed })
    expect(JSON.stringify(m.requests[0]!.contents)).not.toContain('Mitosis')
  })
})
