import { describe, expect, it, vi } from 'vitest'
import { isRepeatedRequest, logAgentIssue, messageSimilarity, redactText, scrubIssueSummary } from '../../server/utils/agent-issues'
import { executeTool } from '../../server/agent/tools'
import { snap } from './helpers'

const profile: any = { name: 'Sam', schoolYear: '3 havo', locale: 'en', subjects: ['Maths'], notes: '' }

describe('redaction', () => {
  it('replaces profile names (words, case-insensitive) and self-introductions, keeps long text', () => {
    const out = redactText('Hi sam jansen, my name is Piet. ik heet Noor. mail a@b.nl ' + 'x'.repeat(900), ['Sam Jansen'])
    expect(out).not.toMatch(/sam|jansen|Piet|Noor|a@b\.nl/i)
    expect(out.length).toBeGreaterThan(500)
    expect(redactText('Samsung', ['Sam'])).toBe('Samsung')
  })
})

describe('report_issue tool', () => {
  const run = (args: unknown) => executeTool('report_issue', args, { snapshot: snap(), profile })
  it('logs silently, scrubs the summary, validates args', () => {
    const r = run({ category: 'misunderstood', severity: 2, summary: 'Student wrote 0612345678 and kid@x.nl' }) as any
    expect(r.result).toEqual({ ok: true, logged: true })
    expect(r.issue.summary).not.toMatch(/0612345678|kid@x/)
    expect(run({ category: 'proposal_rejected', severity: 1, summary: 'x' }).ok).toBe(false)
    expect(run({ category: 'other', severity: 9, summary: 'x' }).ok).toBe(false)
    expect(scrubIssueSummary('x'.repeat(500)).length).toBe(240)
  })
})

describe('similarity and logging', () => {
  it('detects repeats among the last 2 user messages', () => {
    expect(messageSimilarity('Plan my maths test!', 'plan my Maths test')).toBe(1)
    const h = [{ role: 'user', text: 'plan my maths test' }, { role: 'assistant', text: 'ok' }]
    expect(isRepeatedRequest('Plan my history exam please', h)).toBe(false)
    expect(isRepeatedRequest('plan my maths test.', h)).toBe(true)
    expect(isRepeatedRequest('hello', [])).toBe(false)
  })
  it('logAgentIssue never throws and redacts names', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(logAgentIssue({ source: 'levi', category: 'other' }, { db: () => { throw new Error('down') } })).resolves.toBeUndefined()
    const calls: unknown[][] = []
    const db = () => (async (s: TemplateStringsArray, ...v: unknown[]) => { calls.push(v); return [] }) as any
    await logAgentIssue({ source: 'signal', category: 'could_not_help', studentMessage: 'hi Sam', names: ['Sam'] }, { db, random: () => 1 })
    expect(calls[0]).toContain('hi [name]')
    warn.mockRestore()
  })
})
