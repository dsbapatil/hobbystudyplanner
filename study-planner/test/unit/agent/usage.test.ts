import { describe, expect, it } from 'vitest'
import { AGENT_MODEL } from '../../../server/agent/config'
import { runLevi } from '../../../server/agent/levi'
import { plainText } from '../../../server/agent/plain-text'
import { aiBlock, costOf, DEFAULT_LIMITS, meter, noUsage, PER_MINUTE, PRICES, usageReport, type UsageRow } from '../../../server/agent/usage'
import type { LlmClient } from '../../../server/harness'
import { snap } from '../helpers'
import { mockLlm, textTurn } from './mock-llm'

const request = { system: '', contents: [], tools: [], allowToolCalls: false }

describe('counting', () => {
  it('knows the price of the model in use', () => {
    expect(PRICES[AGENT_MODEL]).toBeDefined()
    expect(costOf(AGENT_MODEL, { inputTokens: 1_000_000, cachedTokens: 0, outputTokens: 1_000_000 })).toBeCloseTo(2.8)
    expect(costOf(AGENT_MODEL, { inputTokens: 1_000_000, cachedTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(0.03)
  })

  it('counts tokens with thinking, hidden retries and failures, and passes everything on', async () => {
    let retried = 0
    const client: LlmClient = {
      async generate(_, hooks) {
        hooks?.onRetry?.()
        return { ...textTurn('hi'), usage: { inputTokens: 100, cachedTokens: 40, outputTokens: 10, thoughtTokens: 5 } } as Awaited<ReturnType<LlmClient['generate']>>
      }
    }
    const used = noUsage()
    const reply = await meter(client, used).generate(request, { onRetry: () => retried++ })
    expect(reply.parts?.[0]?.text).toBe('hi')
    expect(retried).toBe(1)
    expect(used).toEqual({ requests: 2, failed: 1, inputTokens: 100, cachedTokens: 40, outputTokens: 15 })
    await expect(meter(mockLlm([new Error('cap')]).client, used).generate(request)).rejects.toThrow('cap')
    expect(used).toMatchObject({ requests: 3, failed: 2 })
  })
})

describe('limits', () => {
  const none = { today: 0, lastMinute: 0, monthCost: 0 }
  it('stops at the daily number, slows down a loop, and at the budget only when asked', () => {
    expect(aiBlock(DEFAULT_LIMITS, none)).toBeNull()
    expect(aiBlock(DEFAULT_LIMITS, { ...none, today: DEFAULT_LIMITS.perDay })).toBe('ai_resting')
    expect(aiBlock(DEFAULT_LIMITS, { ...none, lastMinute: PER_MINUTE })).toBe('ai_slow_down')
    expect(aiBlock(DEFAULT_LIMITS, { ...none, monthCost: 99 })).toBeNull()
    expect(aiBlock({ ...DEFAULT_LIMITS, pauseAtBudget: true }, { ...none, monthCost: 99 })).toBe('ai_resting')
  })

  it('a resting Levi makes no call, and still answers a student in trouble', async () => {
    const { client, requests } = mockLlm([])
    const profile = { name: 'Sam', schoolYear: '', locale: 'en' as const, subjects: [], notes: '' }
    const ask = (message: string) => runLevi({ message, block: 'ai_resting', snapshot: snap(), profile, client })
    const r = await ask('plan my test')
    expect(r.reply.replyText).toContain('break')
    expect(r.aiUnavailable).toBe(false)
    expect((await ask('I want to kill myself')).reply.replyText).not.toContain('break')
    expect(requests).toHaveLength(0)
  })
})

describe('admin report', () => {
  const row = (p: Partial<UsageRow>): UsageRow => ({ day: '2026-12-10', feature: 'chat', student: 'A', actions: 1, requests: 3, failed: 0, inputTokens: 10, cachedTokens: 0, outputTokens: 5, cost: 0.1, ...p })
  it('adds up today and this month, and leaves last month out of the totals', () => {
    const r = usageReport([row({}), row({ cost: 0.2, feature: 'note_buttons' }), row({ feature: 'checkin' }), row({ day: '2026-12-02', student: 'B' }), row({ day: '2026-11-30', cost: 9 }), row({ student: null, feature: 'daily_review' })], '2026-12-10')
    expect(r.today).toMatchObject({ actions: 4, requests: 12 })
    expect(r.month.cost).toBeCloseTo(0.6)
    expect(r.monthForecast).toBeCloseTo(1.86)
    expect(r.byStudent.map((s) => [s.name, s.today])).toEqual([['A', 2], ['B', 0]])
    expect(r.byDay).toHaveLength(30)
    expect(r.byDay[0]!.day).toBe('2026-11-11')
    expect(r.byDay.at(-1)).toMatchObject({ day: '2026-12-10', requests: 12 })
  })
})

describe('chat text', () => {
  it('turns bold and LaTeX into readable text and leaves money alone', () => {
    expect(plainText('**Exams**: $C_6H_{12}O_6 + 6O_2 \\rightarrow 6CO_2$')).toBe('Exams: C₆H₁₂O₆ + 6O₂ → 6CO₂')
    expect(plainText('$a^2 + b^2 = c^2$, $v = \\frac{s}{t}$, $x^{n+1}$')).toBe('a² + b² = c², v = s/t, x^(n+1)')
    expect(plainText('It costs $5 or $10.')).toBe('It costs $5 or $10.')
  })
})
