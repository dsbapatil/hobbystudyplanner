import type { Content } from '@google/genai'
import type { LlmClient, LlmRequest } from '../../../server/harness'

/** The student is on the home page, so the app has switched the agenda skill (propose, schedule) on. */
export const ON_HOME = { page: 'home' as const, widgets: [] }

export type Turn = Content & { finishReason?: string }
export const textTurn = (text: string): Turn => ({ role: 'model', parts: [{ text }] })
export const toolTurn = (...calls: Array<{ name: string; args?: unknown }>): Turn => ({
  role: 'model',
  parts: calls.map((c, i) => ({ functionCall: { id: `c${i}`, name: c.name, args: (c.args ?? {}) as Record<string, unknown> } }))
})

/** A scripted model: each call returns the next turn (an Error is thrown). Requests are recorded. */
export function mockLlm(turns: Array<Turn | Error>) {
  const requests: LlmRequest[] = []
  const client: LlmClient = {
    async generate(req) {
      requests.push(structuredClone(req))
      const t = turns[requests.length - 1]
      if (!t) throw new Error('mock ran out of turns')
      if (t instanceof Error) throw t
      return t
    }
  }
  return { client, requests }
}
