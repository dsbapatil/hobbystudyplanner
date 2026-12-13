import { describe, expect, it, vi } from 'vitest'
import { classifyGeminiError, describeGeminiError, GeminiError, withGeminiRetry } from '../../../server/agent/client'

const httpErr = (status: number, message = 'boom') => Object.assign(new Error(message), { status })
const opts = () => {
  const sleep = vi.fn(async (_ms: number) => {})
  return { sleep, random: () => 0, jitterMs: 0, backoffMs: [1000, 3000] }
}

describe('withGeminiRetry', () => {
  it('retries on 503 then succeeds', async () => {
    const o = opts()
    const fn = vi.fn().mockRejectedValueOnce(httpErr(503)).mockResolvedValueOnce('ok')
    await expect(withGeminiRetry(fn, o)).resolves.toBe('ok')
    expect(fn).toHaveBeenCalledTimes(2)
    expect(o.sleep).toHaveBeenCalledWith(1000)
  })

  it('does not retry 400', async () => {
    const o = opts()
    const fn = vi.fn().mockRejectedValue(httpErr(400, 'bad'))
    await expect(withGeminiRetry(fn, o)).rejects.toMatchObject({ code: 'bad_request', status: 400 })
    expect(fn).toHaveBeenCalledTimes(1)
    expect(o.sleep).not.toHaveBeenCalled()
  })

  it('gives up after max retries on 429 with rate_limited', async () => {
    const o = opts()
    const fn = vi.fn().mockRejectedValue(httpErr(429))
    const err = await withGeminiRetry(fn, o).catch((e) => e)
    expect(err).toBeInstanceOf(GeminiError)
    expect(err.code).toBe('rate_limited')
    expect(fn).toHaveBeenCalledTimes(3)
    expect(o.sleep.mock.calls.map((c) => c[0])).toEqual([1000, 3000])
  })

  it('uses a short server retryDelay on 429', async () => {
    const o = opts()
    const fn = vi.fn().mockRejectedValueOnce(httpErr(429, '{"retryDelay":"2s"}')).mockResolvedValueOnce('ok')
    await withGeminiRetry(fn, o)
    expect(o.sleep).toHaveBeenCalledWith(2000)
  })

  it('classifies and retries timeouts', async () => {
    const o = opts()
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    const fn = vi.fn().mockRejectedValue(timeout)
    await expect(withGeminiRetry(fn, o)).rejects.toMatchObject({ code: 'timeout' })
    expect(fn).toHaveBeenCalledTimes(3)
  })
})

describe('classifyGeminiError', () => {
  it('maps common failures', () => {
    expect(classifyGeminiError(httpErr(503)).code).toBe('overloaded')
    expect(classifyGeminiError(httpErr(403)).code).toBe('auth')
    expect(classifyGeminiError(new Error('fetch failed')).code).toBe('network')
    expect(classifyGeminiError(new Error('503 overloaded')).code).toBe('overloaded')
    expect(classifyGeminiError(new Error('weird')).code).toBe('unknown')
    expect(describeGeminiError(httpErr(429, 'quota'))).toBe('gemini:rate_limited: 429 quota')
  })
})
