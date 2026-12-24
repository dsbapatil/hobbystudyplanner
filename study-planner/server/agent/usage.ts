import type { LlmClient } from '../harness'

/** Counts what the app asks from Gemini and what that costs, about. Pure: saving it is server/utils/ai-usage.ts. */

/** Dollars per million tokens (ai.google.dev/gemini-api/docs/pricing, checked 2026-12-24). Thinking counts as output. */
export const PRICES: Record<string, { input: number; cached: number; output: number }> = {
  'gemini-3.5-flash-lite': { input: 0.3, cached: 0.03, output: 2.5 }
}

export interface Usage {
  requests: number
  /** Requests that gave no answer. */
  failed: number
  /** Includes the cached ones. */
  inputTokens: number
  cachedTokens: number
  /** Includes thinking. */
  outputTokens: number
}

export const noUsage = (): Usage => ({ requests: 0, failed: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0 })

/** In dollars. */
export function costOf(model: string, u: Pick<Usage, 'inputTokens' | 'cachedTokens' | 'outputTokens'>): number {
  const p = PRICES[model]
  if (!p) return 0
  return ((u.inputTokens - u.cachedTokens) * p.input + u.cachedTokens * p.cached + u.outputTokens * p.output) / 1e6
}

/** The same client, but every request (also a retry behind the scenes) is counted in `used`. */
export function meter(client: LlmClient, used: Usage): LlmClient {
  return {
    async generate(request, hooks) {
      used.requests++
      try {
        const reply = await client.generate(request, {
          ...hooks,
          onRetry: () => {
            used.requests++
            used.failed++
            hooks?.onRetry?.()
          }
        })
        used.inputTokens += reply.usage?.inputTokens ?? 0
        used.cachedTokens += reply.usage?.cachedTokens ?? 0
        used.outputTokens += (reply.usage?.outputTokens ?? 0) + (reply.usage?.thoughtTokens ?? 0)
        return reply
      } catch (err) {
        used.failed++
        throw err
      }
    }
  }
}

export interface AiLimits {
  /** Dollars per calendar month. */
  monthlyBudget: number
  /** Over budget: also stop answering students. Without it only the automatic things stop. */
  pauseAtBudget: boolean
  /** Questions and note buttons per student per day. */
  perDay: number
}

export const DEFAULT_LIMITS: AiLimits = { monthlyBudget: 5, pauseAtBudget: false, perDay: 60 }
/** Against a stuck button or a loop; a student who types does not get there. */
export const PER_MINUTE = 8

export type AiBlock = 'ai_resting' | 'ai_slow_down'

export function aiBlock(l: AiLimits, used: { today: number; lastMinute: number; monthCost: number }): AiBlock | null {
  if (used.today >= l.perDay || (l.pauseAtBudget && used.monthCost >= l.monthlyBudget)) return 'ai_resting'
  return used.lastMinute >= PER_MINUTE ? 'ai_slow_down' : null
}

export interface UsageRow extends Usage {
  day: string
  feature: string
  student: string | null
  actions: number
  cost: number
}

export type UsageSum = { actions: number; requests: number; failed: number; tokens: number; cost: number }
export interface UsageReport {
  today: UsageSum
  month: UsageSum
  /** At this pace, for the whole month. */
  monthForecast: number
  byFeature: (UsageSum & { name: string })[]
  byStudent: (UsageSum & { name: string; today: number })[]
  /** The last 30 days, oldest first, also those without use. */
  byDay: { day: string; requests: number; cost: number }[]
}

const sum = (rows: UsageRow[]): UsageSum =>
  rows.reduce(
    (s, r) => ({ actions: s.actions + r.actions, requests: s.requests + r.requests, failed: s.failed + r.failed, tokens: s.tokens + r.inputTokens + r.outputTokens, cost: s.cost + r.cost }),
    { actions: 0, requests: 0, failed: 0, tokens: 0, cost: 0 }
  )

export function usageReport(rows: UsageRow[], today: string): UsageReport {
  const month = rows.filter((r) => r.day.slice(0, 7) === today.slice(0, 7))
  const group = (list: UsageRow[], key: (r: UsageRow) => string) =>
    [...new Set(list.map(key))].map((name) => ({ name, rows: list.filter((r) => key(r) === name) }))
  const monthSum = sum(month)
  const [y, m, d] = today.split('-').map(Number) as [number, number, number]
  const start = Date.UTC(y, m - 1, d)
  return {
    today: sum(month.filter((r) => r.day === today)),
    month: monthSum,
    monthForecast: (monthSum.cost / d) * new Date(Date.UTC(y, m, 0)).getUTCDate(),
    byFeature: group(month, (r) => r.feature).map((g) => ({ name: g.name, ...sum(g.rows) })).sort((a, b) => b.cost - a.cost),
    byStudent: group(month.filter((r) => r.student !== null), (r) => r.student!)
      .map((g) => ({ name: g.name, ...sum(g.rows), today: sum(g.rows.filter((r) => r.day === today && r.feature !== 'checkin')).actions }))
      .sort((a, b) => b.cost - a.cost),
    byDay: Array.from({ length: 30 }, (_, i) => {
      const day = new Date(start - (29 - i) * 86_400_000).toISOString().slice(0, 10)
      const s = sum(rows.filter((r) => r.day === day))
      return { day, requests: s.requests, cost: s.cost }
    })
  }
}
