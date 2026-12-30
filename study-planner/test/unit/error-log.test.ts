import { describe, expect, it, vi } from 'vitest'
import { logError, scrubMessage } from '../../server/utils/error-log'

describe('scrubMessage', () => {
  it('strips API keys', () => {
    const out = scrubMessage('failed with AIzaSyA1234567890abcdefghijkLMNOP and key=abc123def')
    expect(out).not.toContain('AIza')
    expect(out).not.toContain('abc123def')
  })
  it('strips emails and long digit runs but keeps short numbers', () => {
    const out = scrubMessage('mail kid@school.nl phone 0612345678 status 503')
    expect(out).not.toContain('kid@school.nl')
    expect(out).not.toContain('0612345678')
    expect(out).toContain('503')
  })
  it('truncates to 500 chars', () => {
    expect(scrubMessage('x'.repeat(2000)).length).toBe(500)
  })
})

describe('logError', () => {
  it('never throws or rejects when the db throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(logError({ source: 'api', message: 'boom' }, { db: () => { throw new Error('db down') } })).resolves.toBeUndefined()
    await expect(logError({ source: 'api' }, { db: () => (async () => { throw new Error('insert failed') }) as any })).resolves.toBeUndefined()
    warn.mockRestore()
  })
  it('inserts a scrubbed message and prunes with low probability', async () => {
    const calls: unknown[][] = []
    const db = () => (async (strings: TemplateStringsArray, ...values: unknown[]) => { calls.push([strings.join('?'), ...values]); return [] }) as any
    await logError({ source: 'ai_copilot', code: 'rate_limited', message: 'key=SECRET123 a@b.co' }, { db, random: () => 0.5 })
    expect(calls).toHaveLength(1)
    expect(JSON.stringify(calls[0])).not.toContain('SECRET123')
    await logError({ source: 'api' }, { db, random: () => 0 })
    expect(calls.some((c) => String(c[0]).includes('DELETE FROM app_errors'))).toBe(true)
  })
  it('marks the event as logged', async () => {
    const event = { context: {} as Record<string, any> }
    await logError({ source: 'api' }, { event, db: () => (async () => []) as any, random: () => 1 })
    expect(event.context.errorLogged).toBe(true)
  })
  it('leaves the request open for its own errors when the failure was in the background', async () => {
    const waitUntil = vi.fn()
    const event = { context: {} as Record<string, any>, waitUntil }
    await logError({ source: 'api' }, { event, background: true, db: () => (async () => []) as any, random: () => 1 })
    expect(event.context.errorLogged).toBeUndefined()
    expect(waitUntil).toHaveBeenCalledOnce()
  })
})
