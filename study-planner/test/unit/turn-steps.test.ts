import { describe, expect, it } from 'vitest'
import { turnSteps } from '../../app/utils/turn-steps'

describe('turnSteps', () => {
  it('shows thoughts, tools with their results, and other text in order', () => {
    const contents = [
      { role: 'user', parts: [{ text: 'hi' }] },
      { role: 'model', parts: [{ thought: true, text: '**look** first\n' }, { thought: true, thoughtSignature: 's' }, { text: 'One moment' }, { functionCall: { id: 'a', name: 'x', args: { n: 1 } } }, { functionCall: { id: 'b', name: 'x' } }] },
      { role: 'user', parts: [{ functionResponse: { id: 'b', name: 'x', response: { error: 'no' } } }, { functionResponse: { id: 'a', name: 'x', response: { output: 2 } } }] },
      { role: 'model', parts: [{ text: 'Done' }] }
    ]
    expect(turnSteps(contents, 'Done')).toEqual([
      { kind: 'thought', text: 'look first' },
      { kind: 'text', text: 'One moment' },
      { kind: 'tool', name: 'x', args: { n: 1 }, result: { output: 2 }, ok: true },
      { kind: 'tool', name: 'x', args: undefined, result: { error: 'no' }, ok: false }
    ])
  })

  it('survives odd stored data', () => {
    for (const bad of [null, undefined, {}, [], [null], [{ role: 'model' }]]) expect(turnSteps(bad, '')).toEqual([])
  })
})
