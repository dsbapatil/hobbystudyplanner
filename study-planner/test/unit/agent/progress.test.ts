import { beforeEach, describe, expect, it } from 'vitest'
import { runAgent } from '../../../server/agent/loop'
import type { AgentModelClient, ModelTurn } from '../../../server/agent/client'
import { withGeminiRetry } from '../../../server/agent/client'
import { PROGRESS_KEYS, progressKeyForTool, progressPayload } from '../../../server/agent/progress'
import { TOOLS } from '../../../server/agent/tools'
import type { AgentProgress } from '../../../server/agent/types'
import { resetIds, snap } from '../helpers'

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Maths'], notes: '' }
const toolTurn = (name: string, args: unknown = {}): ModelTurn => ({
  text: '',
  functionCalls: [{ id: 'c0', name, args }],
  content: { role: 'model', parts: [{ functionCall: { name, args: args as any } }] }
})
const textTurn = (text: string): ModelTurn => ({ text, functionCalls: [], content: { role: 'model', parts: [{ text }] } })
const mock = (turns: ModelTurn[]): AgentModelClient => {
  let i = 0
  return { generate: async () => turns[i++]! }
}

beforeEach(() => resetIds())

describe('progress events', () => {
  it('emits thinking, tool, thinking in order', async () => {
    const events: AgentProgress[] = []
    await runAgent({
      message: 'hi',
      snapshot: snap(),
      profile,
      client: mock([toolTurn('get_overdue'), textTurn('All good!')]),
      onProgress: (e) => events.push(e)
    })
    expect(events).toEqual([{ kind: 'thinking' }, { kind: 'tool', tool: 'get_overdue' }, { kind: 'thinking' }])
  })

  it('emits finalizing on the forced last step', async () => {
    const events: AgentProgress[] = []
    await runAgent({
      message: 'hi',
      snapshot: snap(),
      profile,
      client: mock([...Array.from({ length: 4 }, () => toolTurn('get_overdue')), textTurn('Done!')]),
      onProgress: (e) => events.push(e)
    })
    expect(events.at(-1)).toEqual({ kind: 'finalizing' })
    expect(events.filter((e) => e.kind === 'finalizing')).toHaveLength(1)
  })

  it('a throwing onProgress does not break the run', async () => {
    const r = await runAgent({
      message: 'hi',
      snapshot: snap(),
      profile,
      client: mock([toolTurn('get_overdue'), textTurn('Fine.')]),
      onProgress: () => {
        throw new Error('boom')
      }
    })
    expect(r.reply.replyText).toBe('Fine.')
    expect(r.aiUnavailable).toBe(false)
  })

  it('withGeminiRetry calls onRetry before each retry', async () => {
    let n = 0
    let retries = 0
    await withGeminiRetry(
      async () => {
        if (n++ < 1) throw Object.assign(new Error('503'), { status: 503 })
        return 'ok'
      },
      { sleep: async () => {}, random: () => 0, onRetry: () => { retries++ } }
    )
    expect(retries).toBe(1)
  })
})

describe('progress keys', () => {
  it('unknown tools map to the generic key', () => {
    expect(progressKeyForTool('does_not_exist')).toBe(PROGRESS_KEYS.generic)
    expect(progressKeyForTool('constructor')).toBe(PROGRESS_KEYS.generic)
    expect(progressPayload({ kind: 'tool', tool: 'nope' })).toEqual({ kind: 'tool', key: PROGRESS_KEYS.generic })
  })
  it('every registered tool has a specific key', () => {
    for (const t of TOOLS) {
      if (t.name === 'show_widget') continue
      expect(progressKeyForTool(t.name), t.name).not.toBe(PROGRESS_KEYS.generic)
    }
  })
})
