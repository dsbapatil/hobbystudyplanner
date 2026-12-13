import { describe, expect, it } from 'vitest'
import { CHECKIN_SENTINEL, resolveCopilotInput } from '../../../server/agent/checkin'
import { runAgent } from '../../../server/agent/loop'
import type { AgentModelClient, ModelRequest, ModelTurn } from '../../../server/agent/client'
import { snap } from '../helpers'

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Maths'], notes: '' }

describe('check-in', () => {
  it('uses the sentinel and drops message/history', () => {
    expect(CHECKIN_SENTINEL).toBe('[CHECKIN]')
    const r = resolveCopilotInput({ checkin: true, message: 'ignored', history: [{ role: 'user', text: 'old' }] })
    expect(r).toEqual({ message: '[CHECKIN]', history: [] })
    expect(resolveCopilotInput({ message: 'hi', history: [{ role: 'user', text: 'a' }] })).toEqual({
      message: 'hi',
      history: [{ role: 'user', text: 'a' }]
    })
  })

  it('runs the loop with the sentinel and returns a chat_only reply', async () => {
    const requests: ModelRequest[] = []
    const turn: ModelTurn = {
      text: JSON.stringify({ replyText: 'Hi Sam! Ready for a light day?', intent: 'chat_only' }),
      functionCalls: [],
      content: { role: 'model', parts: [{ text: '' }] }
    }
    const client: AgentModelClient = {
      async generate(req) {
        requests.push(structuredClone(req))
        return turn
      }
    }
    const input = resolveCopilotInput({ checkin: true, history: [{ role: 'user', text: 'stale' }] })
    const r = await runAgent({ ...input, snapshot: snap(), profile, client })
    expect(r.reply).toEqual({ replyText: 'Hi Sam! Ready for a light day?', intent: 'chat_only' })
    // Only the sentinel reaches the model as the sole user turn; no stored student history.
    expect(requests[0]!.contents).toEqual([{ role: 'user', parts: [{ text: CHECKIN_SENTINEL }] }])
  })
})
