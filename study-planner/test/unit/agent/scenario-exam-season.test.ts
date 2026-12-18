import { describe, expect, it } from 'vitest'
import {
  DOC_SUBJECTS,
  buildSnapshot,
  createMockClient,
  evaluateScenario,
  paceClient,
  runScenario
} from '../../../server/agent/evals/scenario-exam-season'
import type { AgentModelClient } from '../../../server/agent/client'

describe('exam season scenario harness (mock model)', () => {
  it('fixture has vacation overrides and rest days', () => {
    const s = buildSnapshot()
    expect(s.overrides.filter((o) => o.dayType === 'rest').map((o) => o.date)).toEqual(['2026-12-25', '2027-01-01'])
    expect(s.overrides.every((o) => o.dayType === 'vacation' || o.dayType === 'rest')).toBe(true)
    expect(s.overrides.at(-1)?.date).toBe('2027-01-03')
  })

  it('runs end to end offline and the report passes', async () => {
    const run = await runScenario({ client: createMockClient(), maxTurns: 25 })
    const report = evaluateScenario(run)
    expect(run.snapshot.exams).toHaveLength(DOC_SUBJECTS.length)
    expect(report.coverage.percent).toBe(100)
    for (const c of report.checks.filter((x) => !x.info)) expect(c.pass, `${c.id}: ${c.detail}`).toBe(true)
    expect(run.turns.length).toBeLessThanOrEqual(25)
  }, 30_000) // CPU-heavy: the default 5 s is too short when the whole suite runs on a busy machine

  it('paceClient retries on 429 with backoff and spaces calls', async () => {
    const sleeps: number[] = []
    let n = 0
    const inner: AgentModelClient = {
      async generate() {
        if (++n < 3) throw new Error('429 RESOURCE_EXHAUSTED')
        return { text: 'ok', functionCalls: [], content: { role: 'model', parts: [{ text: 'ok' }] } }
      }
    }
    const c = paceClient(inner, { minGapMs: 5000, backoffMs: 60000, retries: 3, sleep: async (ms) => void sleeps.push(ms) })
    const r = await c.generate({ model: 'm', systemInstruction: '', contents: [] })
    expect(r.text).toBe('ok')
    expect(sleeps.filter((s) => s === 60000)).toHaveLength(2)
  })

  it('paceClient gives up after the retry budget', async () => {
    const inner: AgentModelClient = { generate: async () => { throw new Error('503 UNAVAILABLE') } }
    const c = paceClient(inner, { minGapMs: 0, backoffMs: 1, retries: 3, sleep: async () => {} })
    await expect(c.generate({ model: 'm', systemInstruction: '', contents: [] })).rejects.toThrow('503')
  })
})
