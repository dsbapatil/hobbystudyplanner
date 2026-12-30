import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A fresh module per test: it remembers what was already sent.
let report: typeof import('../../app/utils/report-error').reportClientError
const post = vi.fn()
const bodies = () => post.mock.calls.map((c) => c[1].body)

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  post.mockReset().mockResolvedValue({ ok: true })
  vi.stubGlobal('window', { location: { pathname: '/notes' } })
  vi.stubGlobal('$fetch', post)
  report = (await import('../../app/utils/report-error')).reportClientError
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('reportClientError', () => {
  it('sends the message, kind and page, each message once', () => {
    report('error', new TypeError('boom'))
    report('vue', new TypeError('boom'))
    expect(bodies()).toEqual([{ message: 'boom', kind: 'error', route: '/notes' }])
  })
  it('skips ApiErrors, which the server logs itself', () => {
    report('caught', Object.assign(new Error('not_found'), { name: 'ApiError' }))
    expect(post).not.toHaveBeenCalled()
  })
  it('stops after 20 reports and survives odd values', () => {
    for (const odd of [null, undefined, 42, {}]) expect(() => report('error', odd)).not.toThrow()
    for (let i = 0; i < 40; i++) report('error', `e${i}`)
    expect(post).toHaveBeenCalledTimes(20)
  })
  it('tries again without a connection, but not when the server answered', async () => {
    post.mockRejectedValueOnce(new Error('offline'))
    report('network', 'GET /api/init: network')
    await vi.advanceTimersByTimeAsync(31_000)
    expect(post).toHaveBeenCalledTimes(2)

    post.mockRejectedValueOnce(Object.assign(new Error('no'), { statusCode: 500 }))
    report('error', 'other')
    await vi.advanceTimersByTimeAsync(300_000)
    expect(post).toHaveBeenCalledTimes(3)
  })
  it('does nothing during server rendering', () => {
    vi.stubGlobal('window', undefined)
    report('render', 'x')
    expect(post).not.toHaveBeenCalled()
  })
})
