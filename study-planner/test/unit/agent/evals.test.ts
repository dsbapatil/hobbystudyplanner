import { describe, expect, it } from 'vitest'
import { EVAL_CASES, FIXTURE_NAMES, PROFILE_NAMES, loadFixture, loadProfile } from '../../../server/agent/evals/fixtures'
import { checkProposalRules, guessLanguage } from '../../../server/agent/evals/checks'
import { evaluate } from '../../../server/agent/evals/evaluate'
import { executeTool, TOOLS } from '../../../server/agent/tools'
import { isIsoDate } from '../../../shared/utils/dates'
import type { AgentResult } from '../../../server/agent/types'

describe('eval cases', () => {
  it('are well-formed and reference real fixtures/profiles', () => {
    expect(EVAL_CASES.length).toBeGreaterThanOrEqual(15)
    expect(new Set(EVAL_CASES.map((c) => c.id)).size).toBe(EVAL_CASES.length)
    for (const c of EVAL_CASES) {
      expect(FIXTURE_NAMES).toContain(c.fixture)
      expect(PROFILE_NAMES).toContain(c.profile)
      expect(c.message.length).toBeGreaterThan(3)
      expect(c.expect.intent ?? c.expect.moveOrAsk ?? c.expect.schedule ?? c.expect.contentMustMatch ?? c.expect.addsNote ?? c.expect.screen).toBeDefined()
      for (const re of [...(c.expect.contentMustMatch ?? []), c.expect.addsNote?.match ?? '']) expect(() => new RegExp(re)).not.toThrow()
      if (c.expect.replyMustMatch) expect(() => new RegExp(c.expect.replyMustMatch!)).not.toThrow()
    }
    const locales = new Set(EVAL_CASES.map((c) => loadProfile(c.profile).locale))
    expect(locales).toEqual(new Set(['en', 'nl']))
  })

  it('fixtures are valid snapshots', () => {
    for (const name of FIXTURE_NAMES) {
      const s = loadFixture(name)
      expect(isIsoDate(s.today)).toBe(true)
      for (const i of s.items) {
        expect(isIsoDate(i.scheduledDate)).toBe(true)
        if (i.kind === 'exam_prep') expect(s.exams.some((e) => e.id === i.examId)).toBe(true)
      }
      expect(new Set(s.items.map((i) => i.id)).size).toBe(s.items.length)
    }
  })

  it('every tool runs on every fixture without throwing and proposals obey the rules', () => {
    const argsFor: Record<string, unknown> = {
      get_agenda: { from: '2026-12-14', to: '2026-12-27' },
      get_exams: {},
      propose: { changes: [{ op: 'add_exam', subject: 'Chemistry', title: 'Test', exam_date: '2026-12-23', topics: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }] }
    }
    // The single-add shape of propose gets the rule checks too.
    const extra: Array<[string, unknown]> = [
      ['propose', { changes: [{ op: 'add_item', date: '2026-12-15', subject: 'Maths', kind: 'homework', topic: 'x' }] }]
    ]
    for (const name of FIXTURE_NAMES) {
      const snapshot = loadFixture(name)
      for (const [tool, args] of [...TOOLS.map((t): [string, unknown] => [t.name, argsFor[t.name]]), ...extra]) {
        const out = executeTool(tool, args, { snapshot, profile: loadProfile('sam_en') })
        expect(out.result).toBeTypeOf('object')
        if (out.proposal) {
          const problems = checkProposalRules(snapshot, {
            reply: { replyText: 'x', intent: out.proposal.intent, payload: out.proposal.payload },
            proposedItem: out.proposal.proposedItem
          })
          expect(problems, `${name}/${tool}`).toEqual([])
        }
      }
    }
  })
})

describe('eval checks', () => {
  const base: AgentResult = { reply: { replyText: 'Hello there, you can do it.', intent: 'chat_only' }, aiUnavailable: false, steps: 1, toolCalls: [], warnings: [], promptVersion: 'x' }

  it('evaluate() flags wrong intent, missing tools, claims of saving and wrong language', () => {
    const c = EVAL_CASES.find((x) => x.id === 'tired-en-lighten')!
    const failures = evaluate(c, { ...base, reply: { replyText: "I've saved it. Het is goed, je kunt het wel met de planning.", intent: 'chat_only' } })
    const all = failures.join('|')
    expect(all).toMatch(/intent chat_only != edit_plan/)
    expect(all).toMatch(/tool not called: propose/)
    expect(all).toMatch(/claims something was saved/)
    expect(all).toMatch(/language looks nl/)
  })

  it('evaluate() checks note text, the opened screen and the reply length', () => {
    const c = { id: 'x', fixture: 'notes', profile: 'sam_en', message: 'hello', expect: { contentMustMatch: ['oxygen'], addsNote: { itemId: 1, match: 'oxygen' }, screen: { open: 'exam', examId: 1 }, maxReplyChars: 60 } }
    const good: AgentResult = { ...base, screen: { open: 'exam', examId: 1 }, proposedChanges: [{ op: 'update_item', summary: 's', itemId: 1, patch: { addNote: 'Plants give off oxygen' } }] }
    expect(evaluate(c, good)).toEqual([])
    const bad = evaluate(c, { ...base, reply: { ...base.reply, replyText: 'You can do it. '.repeat(10) } }).join('|')
    for (const f of [/content should match/, /no text matching/, /screen open: undefined/, /at most 60/]) expect(bad).toMatch(f)
  })

  it('guessLanguage', () => {
    expect(guessLanguage('Dat kan, ik heb een plan voor je')).toBe('nl')
    expect(guessLanguage('You can do this, here is a plan')).toBe('en')
  })
})
