import { beforeEach, describe, expect, it } from 'vitest'
import type { StudentProfile } from '../../../shared/types/planner'
import type { AgentModelClient, ModelRequest, ModelTurn } from '../../../server/agent/client'
import { runAgent } from '../../../server/agent/loop'
import { runLevi } from '../../../server/agent/levi'
import { buildContextText } from '../../../server/agent/context'
import { executeTool } from '../../../server/agent/tools'
import type { OpenProposal, ToolContext } from '../../../server/agent/types'
import { exam, item, resetIds, snap, TODAY } from '../helpers'

const profile: StudentProfile = { name: 'Sam', schoolYear: '3 havo', locale: 'en', subjects: ['Maths'], notes: '' }
const run = (name: string, args: unknown, ctx: Partial<ToolContext> = {}) => executeTool(name, args, { snapshot: snap(), profile, ...ctx })

const call = (name: string, args: unknown = {}) => ({ name, args })
const toolTurn = (...calls: Array<{ name: string; args: unknown }>): ModelTurn => ({
  text: '',
  functionCalls: calls.map((c, i) => ({ id: `c${i}`, ...c })),
  content: { role: 'model', parts: calls.map((c) => ({ functionCall: { name: c.name, args: c.args as any } })) }
})
const textTurn = (text: string): ModelTurn => ({ text, functionCalls: [], content: { role: 'model', parts: [{ text }] } })
function mock(turns: ModelTurn[]) {
  const requests: ModelRequest[] = []
  const client: AgentModelClient = {
    async generate(req) {
      requests.push(structuredClone(req))
      const t = turns[requests.length - 1]
      if (!t) throw new Error('mock ran out of turns')
      return t
    }
  }
  return { client, requests }
}

beforeEach(() => resetIds())

const fridayRule = { op: 'set_rule', action: 'never', condition: 'task.subject == "Maths" and day.weekday == "fri"', remark: 'No Maths on Fridays' }
const card: OpenProposal = {
  options: [
    { id: 'a', recommended: true, lines: ['Move Fractions to Thursday'], warnings: [], needsOverride: false },
    { id: 'b', recommended: false, lines: ['Move Fractions to Monday 21 Dec'], warnings: ['That is on or after your test'], needsOverride: true }
  ]
}

describe('set_rule and remove_rule', () => {
  it('proposes the rule and reports what the engine will move for it', () => {
    const snapshot = snap({ exams: [exam()], items: [item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-18' })] })
    const r = run('propose_changes', { changes: [fridayRule] }, { snapshot })
    expect(r.ok).toBe(true)
    expect(r.proposal).toEqual({ intent: 'edit_plan', proposedChanges: [expect.objectContaining(fridayRule)] })
    expect((r.result as any).agenda_check.also_changes).toHaveLength(1)
  })

  it.each([
    ['task.subject = "Maths"', 'unknown operator "="'],
    ['subject == "Maths"', 'unknown variable "subject"'],
    ['day.weekday == "friday"', 'unknown day.weekday value "friday"'],
    ['day.minutes', 'must be true/false']
  ])('gives the model the reason for a bad condition: %s', (condition, message) => {
    const r = run('propose_changes', { changes: [{ ...fridayRule, condition }] })
    expect(r.proposal).toBeUndefined()
    expect(r.result).toMatchObject({ ok: false, error: 'invalid_rule', op_index: 0 })
    expect(r.result.message).toContain(message)
  })

  it('removes a rule by id, and only one that exists', () => {
    const snapshot = snap({ rules: [{ id: 7, action: 'never', condition: fridayRule.condition, remark: 'No Maths on Fridays' }] })
    expect(run('propose_changes', { changes: [{ op: 'remove_rule', rule_id: 7 }] }, { snapshot }).proposal?.proposedChanges).toEqual([expect.objectContaining({ op: 'remove_rule', ruleId: 7 })])
    expect(run('propose_changes', { changes: [{ op: 'remove_rule', rule_id: 8 }] }, { snapshot }).result).toMatchObject({ error: 'not_found', message: expect.stringContaining('no rule with id 8') })
  })

  it('puts the rules in the agent context', () => {
    const text = buildContextText(snap({ rules: [{ id: 7, action: 'avoid', condition: 'day.weekday == "sun"', remark: 'Rather not on Sundays' }] }), profile)
    expect(text).toContain('- #7 avoid: day.weekday == "sun" (Rather not on Sundays)')
  })

  it('a placement that breaks a rule of the student is proposed with their remark', () => {
    const snapshot = snap({ exams: [exam()], rules: [{ id: 7, action: 'never', condition: fridayRule.condition, remark: 'No Maths on Fridays' }] })
    const r = run('propose_changes', { changes: [{ op: 'add_item', date: '2026-12-18', subject: 'Maths', category: 'exam_prep', topic: 'Fractions' }] }, { snapshot })
    expect(r.proposal?.intent).toBe('edit_plan')
    expect((r.result as any).options.find((o: any) => o.needs_override).warnings).toEqual(['that breaks one of the student\'s own rules: "No Maths on Fridays"'])
  })

  it('reaches the client through runLevi, also when it breaks a rule', async () => {
    const snapshot = snap({ items: [item({ category: 'homework' })] })
    const m = mock([toolTurn(call('propose_changes', { changes: [{ op: 'update_item', item_id: 1, date: '2026-12-16' }] })), textTurn('Homework normally stays put, but you can do it anyway.')])
    const r = await runLevi({ message: 'move my homework to wednesday', snapshot, profile, client: m.client })
    expect(r.reply.intent).toBe('edit_plan')
    expect(r.proposedChanges).toEqual([expect.objectContaining({ op: 'update_item', itemId: 1 })])
  })
})

describe('request params', () => {
  const add = { op: 'add_item', date: TODAY, subject: 'Maths', category: 'homework', topic: 'Ex 7' }

  it('are carried next to the changes, in camelCase', () => {
    const r = run('propose_changes', { changes: [add], params: { exclude_dates: ['2026-12-20'], exclude_weekdays: ['sat'], max_minutes_per_day: 60 } })
    expect(r.proposal).toEqual({
      intent: 'edit_plan',
      proposedChanges: [expect.objectContaining({ op: 'add_item' })],
      proposeParams: { excludeDates: ['2026-12-20'], excludeWeekdays: ['sat'], maxMinutesPerDay: 60 }
    })
  })

  it('are left out when empty', () => {
    expect(run('propose_changes', { changes: [add], params: {} }).proposal).toEqual({ intent: 'add_item', proposedItem: expect.any(Object) })
  })

  it('limit the dates the tool picks itself', () => {
    const snapshot = snap({ exams: [exam({ examDate: '2026-12-17' })] })
    const r = run('propose_changes', { changes: [{ op: 'add_exam_topics', exam_id: 1, topics: ['a'] }], params: { exclude_weekdays: ['mon', 'tue'] } }, { snapshot })
    expect(r.proposal?.proposedChanges).toEqual([expect.objectContaining({ item: expect.objectContaining({ date: '2026-12-16' }) })])
  })

  it('limit where the knock-on moves go', () => {
    const snapshot = snap({ exams: [exam({ examDate: '2026-12-19' })], items: [item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-18' })] })
    const r = run('propose_changes', { changes: [{ op: 'update_exam', exam_id: 1, exam_date: '2026-12-18' }], params: { exclude_dates: ['2026-12-14', '2026-12-15', '2026-12-16'] } }, { snapshot })
    expect((r.result as any).agenda_check.also_changes).toEqual([expect.stringContaining('2026-12-17')])
  })

  it.each(['levi', 'classic'])('reach the result of the %s loop', async (loop) => {
    const m = mock([toolTurn(call('propose_changes', { changes: [add], params: { exclude_weekdays: ['sat'] } })), textTurn('Have a look at the card.')])
    const r = await (loop === 'levi' ? runLevi : runAgent)({ message: 'not saturday', snapshot: snap(), profile, client: m.client })
    expect(r.proposedChanges).toHaveLength(1)
    expect(r.proposeParams).toEqual({ excludeWeekdays: ['sat'] })
  })
})

describe('schedule tool', () => {
  it('needs a card on screen', () => {
    expect(run('schedule', { option_id: 'a' }).result).toMatchObject({ ok: false, error: 'no_open_proposal' })
  })

  it('needs an option that is on the card', () => {
    const r = run('schedule', { option_id: 'c' }, { openProposal: card })
    expect(r.result).toMatchObject({ ok: false, error: 'unknown_option', options: ['a', 'b'] })
    expect(r.applyOption).toBeUndefined()
  })

  it.each([undefined, false])('needs override: true for a rule-breaking option (override %s)', (override) => {
    const r = run('schedule', { option_id: 'b', override }, { openProposal: card })
    expect(r.result).toMatchObject({ ok: false, error: 'override_required', warnings: ['That is on or after your test'] })
    expect(r.applyOption).toBeUndefined()
  })

  it('returns the option to apply, with override only where the option needs it', () => {
    expect(run('schedule', { option_id: 'b', override: true }, { openProposal: card }).applyOption).toEqual({ id: 'b', override: true })
    expect(run('schedule', { option_id: 'a', override: true }, { openProposal: card }).applyOption).toEqual({ id: 'a', override: false })
  })

  it('refuses when a new proposal was made in the same turn', () => {
    expect(run('schedule', { option_id: 'a' }, { openProposal: card, newProposal: true }).result).toMatchObject({ error: 'new_card_not_seen' })
  })

  for (const [name, loop] of [['levi', runLevi], ['classic', runAgent]] as const) {
    describe(name, () => {
      const yes = (turns: ModelTurn[], openProposal: OpenProposal | undefined = card) => {
        const m = mock(turns)
        return loop({ message: 'yes, do A', snapshot: snap(), profile, client: m.client, openProposal }).then((r) => ({ r, ...m }))
      }

      it('shows the card to the model and returns applyOption', async () => {
        const { r, requests } = await yes([toolTurn(call('schedule', { option_id: 'a' })), textTurn('Saving that now')])
        const sent = JSON.stringify([requests[0]!.systemInstruction, requests[0]!.contents])
        expect(sent).toContain('option a (recommended)')
        expect(sent).toContain('Move Fractions to Thursday')
        expect(r.applyOption).toEqual({ id: 'a', override: false })
        expect(r.reply).toEqual({ replyText: 'Saving that now', intent: 'chat_only' })
      })

      it('says "Saving that now" when the model writes nothing', async () => {
        const { r } = await yes([toolTurn(call('schedule', { option_id: 'a' })), textTurn('')])
        expect(r.applyOption).toEqual({ id: 'a', override: false })
        expect(r.reply.replyText).toBe('Saving that now.')
      })

      it('drops applyOption when a new card is made afterwards', async () => {
        const { r } = await yes([
          toolTurn(call('schedule', { option_id: 'a' })),
          toolTurn(call('propose_changes', { changes: [fridayRule] })),
          textTurn('Have a look at the card.')
        ])
        expect(r.applyOption).toBeUndefined()
        expect(r.proposedChanges).toHaveLength(1)
      })
    })
  }

  it('does not let Levi say it is done before the client has applied it', async () => {
    const m = mock([toolTurn(call('schedule', { option_id: 'a' })), textTurn('Done! I moved it.'), textTurn('I have saved it for you.')])
    const r = await runLevi({ message: 'yes', snapshot: snap(), profile, client: m.client, openProposal: card })
    expect(r.applyOption).toEqual({ id: 'a', override: false })
    expect(r.reply.replyText).toBe('Saving that now.')
    expect(JSON.stringify(m.requests[2]!.contents.at(-1))).toContain('saving it now')
  })

  it('does not let Levi say it is saving when the tool did not succeed', async () => {
    const m = mock([toolTurn(call('schedule', { option_id: 'b' })), textTurn('Saving that now.')])
    const r = await runLevi({ message: 'yes', snapshot: snap(), profile, client: m.client, openProposal: card })
    expect(r.applyOption).toBeUndefined()
    expect(r.reply.replyText).toMatch(/haven't changed anything/)
  })
})

describe('pinned items', () => {
  const snapshot = () =>
    snap({
      exams: [exam({ examDate: '2026-12-22' })],
      items: [
        item({ category: 'exam_prep', examId: 1, scheduledDate: TODAY, pinned: true }),
        item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-11', pinned: true })
      ]
    })

  it('lighten leaves them alone', () => {
    const r = run('find_options', { mode: 'lighten', date: TODAY }, { snapshot: snapshot() })
    expect(r.proposal).toBeUndefined()
    expect((r.result as any).note).toContain('pinned')
  })

  it('catch_up and replan leave them alone', () => {
    expect(run('find_options', { mode: 'catch_up', item_ids: [2] }, { snapshot: snapshot() }).proposal).toBeUndefined()
    const replan = run('find_options', { keep_free_dates: [TODAY] }, { snapshot: snapshot() })
    expect((replan.proposal?.payload?.reshuffleOptions ?? []).flatMap((o) => o.moves).filter((m) => m.itemId === 1)).toEqual([])
  })
})
