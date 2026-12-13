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
      expect(c.expect.intent ?? c.expect.moveOrAsk).toBeDefined()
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
        if (i.category === 'exam_prep') expect(s.exams.some((e) => e.id === i.examId)).toBe(true)
      }
      expect(new Set(s.items.map((i) => i.id)).size).toBe(s.items.length)
    }
  })

  it('every tool runs on every fixture without throwing and proposals obey the rules', () => {
    const argsFor: Record<string, unknown> = {
      get_schedule: { from: '2026-12-14', to: '2026-12-27' },
      get_exams: {},
      get_overdue: {},
      find_free_slots: { count: 5 },
      propose_exam_plan: { subject: 'Chemistry', title: 'Test', exam_date: '2026-12-23', topics: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] },
      propose_reshuffle: {},
      propose_item: { date: '2026-12-15', subject: 'Maths', category: 'homework', topic: 'x' },
      propose_lighten_day: { date: '2026-12-14' },
      show_widget: { mode: 'normal_day' }
    }
    for (const name of FIXTURE_NAMES) {
      const snapshot = loadFixture(name)
      for (const t of TOOLS) {
        const out = executeTool(t.name, argsFor[t.name], { snapshot, profile: loadProfile('sam_en') })
        expect(out.result).toBeTypeOf('object')
        if (out.proposal) {
          const problems = checkProposalRules(snapshot, {
            reply: { replyText: 'x', intent: out.proposal.intent, payload: out.proposal.payload },
            proposedItem: out.proposal.proposedItem
          })
          expect(problems, `${name}/${t.name}`).toEqual([])
        }
      }
    }
  })
})

describe('eval checks', () => {
  const base: AgentResult = { reply: { replyText: 'Hello there, you can do it.', intent: 'chat_only' }, aiUnavailable: false, steps: 1, toolCalls: [], warnings: [], promptVersion: 'x' }

  it('rule checker catches a draft date after the exam and a homework move', () => {
    const snapshot = loadFixture('full_today')
    const bad = checkProposalRules(snapshot, {
      reply: { replyText: 'x', intent: 'plan_exam', payload: { syllabusDraft: { subject: 'S', title: 'T', examDate: '2026-12-20', items: [{ topicOrSection: 'a', scheduledDate: '2026-12-21' }] } } }
    })
    expect(bad.length).toBeGreaterThan(0)
    const hw = checkProposalRules(snapshot, {
      reply: {
        replyText: 'x',
        intent: 'reshuffle',
        payload: { reshuffleOptions: [{ id: 'o', strategy: 'custom', title: { text: '' }, description: { text: '' }, unplacedItemIds: [], moves: [{ itemId: 1, newDate: '2026-12-15', newStatus: 'pending' }] }] }
      }
    })
    expect(hw.join()).toMatch(/homework/)
  })

  it('evaluate() flags wrong intent, missing tools, claims of saving and wrong language', () => {
    const c = EVAL_CASES.find((x) => x.id === 'tired-en-lighten')!
    const failures = evaluate(c, { ...base, reply: { replyText: "I've saved it. Het is goed, je kunt het wel met de planning.", intent: 'chat_only' } })
    const all = failures.join('|')
    expect(all).toMatch(/intent chat_only != lighten_today/)
    expect(all).toMatch(/tool not called: propose_lighten_day/)
    expect(all).toMatch(/claims something was saved/)
    expect(all).toMatch(/language looks nl/)
  })

  it('guessLanguage', () => {
    expect(guessLanguage('Dat kan, ik heb een plan voor je')).toBe('nl')
    expect(guessLanguage('You can do this, here is a plan')).toBe('en')
  })
})
