import { beforeEach, describe, expect, it } from 'vitest'
import { runLevi } from '../../../server/agent/levi'
import { ON_HOME } from './mock-llm'
import { MAX_ACTIVE_SKILLS } from '../../../server/agent/config'
import { AGENT_SKILLS, skillsForScreen } from '../../../server/agent/skills'
import { TOOLS } from '../../../server/agent/tools'
import type { OpenProposal } from '../../../server/agent/types'
import { exam, item, resetIds, snap } from '../helpers'
import { mockLlm, textTurn, toolTurn, type Turn } from './mock-llm'

// Every Levi tool, called by a scripted model through the real harness: declared, run, result returned, collected.

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Maths'], notes: '' }
const snapshot = () => snap({ exams: [exam()], items: [item({ kind: 'exam_prep', examId: 1, scheduledDate: '2026-12-15' })] })
const card: OpenProposal = { options: [{ id: 'a', recommended: true, lines: ['Move it'], warnings: [], needsOverride: false }] }

const run = (turns: Turn[], extra: Partial<Parameters<typeof runLevi>[0]> = {}) => {
  const m = mockLlm(turns)
  return runLevi({ message: 'x', snapshot: snapshot(), profile, client: m.client, uiContext: ON_HOME, ...extra }).then((r) => ({ r, ...m }))
}

beforeEach(() => resetIds())

describe('Levi on the harness: tool wiring', () => {
  it('offers exactly the domain tools plus the harness built-ins, once each', async () => {
    const { requests } = await run([textTurn('hi')])
    const names = requests[0]!.tools.map((t) => t.name).sort()
    // draft_note comes with the notes skill, which is not on here.
    expect(names).toEqual([...TOOLS.map((t) => t.name).filter((n) => n !== 'draft_note'), 'read_skill_file', 'read_tool_result', 'update_state'].sort())
    expect(new Set(names).size).toBe(names.length)
  })

  it('has propose and schedule only while the agenda skill is on', async () => {
    const names = (q: { tools: Array<{ name?: string }> }) => q.tools.map((t) => t.name)
    const off = { uiContext: undefined }
    const { r, requests } = await run([toolTurn({ name: 'propose', args: {} }), toolTurn({ name: 'load_skill', args: { id: 'agenda' } }), textTurn('hi')], off)
    expect(names(requests[0]!)).not.toContain('propose')
    expect(names(requests[0]!)).not.toContain('schedule')
    expect(requests[0]!.system).not.toContain('Hard rules')
    expect(JSON.stringify(requests[1]!.contents.at(-1))).toContain('comes with the skill')
    expect(names(requests[2]!)).toEqual(expect.arrayContaining(['propose', 'schedule']))
    expect(requests[2]!.system).toContain('Hard rules')
    expect(r.skillsUsed).toEqual(['agenda'])
  })

  it('the app switches skills on from the screen, the open card and the check-in', () => {
    const page = (p: 'home' | 'notes' | 'profile') => ({ page: p, widgets: [] })
    const on = (x: Partial<Parameters<typeof skillsForScreen>[0]>) => skillsForScreen({ checkin: false, openCard: false, ...x })
    expect(on({})).toEqual([])
    expect(on({ ui: page('home') })).toEqual(['agenda'])
    expect(on({ ui: page('profile') })).toEqual(['app-help'])
    expect(on({ ui: page('notes') })).toEqual(['notes'])
    expect(on({ ui: { ...page('home'), focus: { widget: 'TaskBookCard', refs: {} } } })).toEqual(['notes'])
    expect(on({ ui: page('notes'), openCard: true })).toEqual(['notes', 'agenda'])
    expect(on({ checkin: true })).toEqual(['agenda'])
  })

  it('all skills fit next to each other, so none pushes the agenda tools out', () => {
    expect(AGENT_SKILLS.length).toBeLessThanOrEqual(MAX_ACTIVE_SKILLS)
  })

  // [tool, arguments, extra run options, what must hold afterwards]
  const cases: Array<[string, Record<string, unknown>, Partial<Parameters<typeof runLevi>[0]>, (r: Awaited<ReturnType<typeof run>>['r']) => void]> = [
    ['get_agenda', {}, {}, () => {}],
    ['get_exams', {}, {}, () => {}],
    ['get_progress', {}, {}, () => {}],
    ['get_topic_notes', { query: 'fractions' }, {}, () => {}],
    ['get_setup', {}, {}, () => {}],
    ['load_skill', { id: 'coaching' }, {}, (r) => expect(r.skillsUsed).toEqual(['agenda', 'coaching'])],
    ['propose', { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-16' }] }, {}, (r) => expect(r.proposedChanges?.[0]?.op).toBe('update_item')],
    ['schedule', { option_id: 'a' }, { openProposal: card }, (r) => expect(r.applyOption).toEqual({ id: 'a' })],
    ['show_screen', { open: 'day', date: '2026-12-18' }, {}, (r) => expect(r.screen).toEqual({ open: 'day', date: '2026-12-18' })],
    ['draft_note', { task_id: 1, blocks: [{ type: 'text', html: '<p>x</p>' }] }, { uiContext: { page: 'notes', widgets: [] } }, (r) => expect(r.noteDraft?.taskId).toBe(1)],
    ['save_memory', { category: 'like', content: 'Likes flashcards' }, {}, (r) => expect(r.memoryOps).toEqual([{ kind: 'save', category: 'like', content: 'Likes flashcards' }])],
    ['forget_memory', { id: 7 }, { memories: [{ id: 7, category: 'like', content: 'Likes flashcards' }] }, (r) => expect(r.memoryOps?.[0]?.kind).toBe('forget')],
    ['report_issue', { category: 'other', severity: 1, summary: 'test issue' }, {}, (r) => expect(r.reportedIssue).toMatchObject({ category: 'other', severity: 1 })]
  ]

  it.each(cases)('%s: runs, comes back ok and is collected', async (name, args, extra, check) => {
    const { r, requests } = await run([toolTurn({ name, args }), textTurn(name === 'schedule' ? 'Saving that now.' : 'Okay.')], extra)
    expect(r.toolCalls).toEqual([expect.objectContaining({ name, ok: true })])
    expect(r.aiUnavailable).toBe(false)
    expect(JSON.stringify(requests[1]!.contents.at(-1))).toContain(name) // the model got the result back
    check(r)
  })

  it('covers every tool', () => {
    expect(cases.map((c) => c[0]).sort()).toEqual(TOOLS.map((t) => t.name).sort())
  })

  it('a rejected call is logged as failed and the model can recover in the next step', async () => {
    const { r } = await run([toolTurn({ name: 'get_agenda', args: { from: 'tomorrow' } }), toolTurn({ name: 'get_agenda', args: {} }), textTurn('Here you go.')])
    expect(r.toolCalls.map((c) => c.ok)).toEqual([false, true])
    expect(r.reply.replyText).toBe('Here you go.')
  })

  it('identical read calls in one turn run once; calls beyond the per-step limit are refused', async () => {
    const reads = Array.from({ length: 8 }, (_, i) => ({ name: 'get_exams', args: i < 4 ? {} : { subject: `s${i}` } }))
    const { r } = await run([toolTurn(...reads), textTurn('ok')])
    expect(r.toolCalls).toHaveLength(8)
    expect(r.toolCalls.filter((c) => !c.ok).length).toBeGreaterThanOrEqual(2) // 8 calls, limit 6
  })

  it('collects results from several tools in one turn', async () => {
    const { r } = await run([
      toolTurn(
        { name: 'propose', args: { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-16' }] } },
        { name: 'save_memory', args: { category: 'like', content: 'Likes flashcards' } },
        { name: 'report_issue', args: { category: 'other', severity: 1, summary: 'x' } }
      ),
      textTurn('Pick one below.')
    ])
    expect(r.proposedChanges).toBeDefined()
    expect(r.memoryOps).toHaveLength(1)
    expect(r.reportedIssue).toBeDefined()
  })
})
