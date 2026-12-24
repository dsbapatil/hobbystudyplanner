/** One thing Levi did in a turn, in order. For the admin session details. */
export type TurnStep =
  | { kind: 'thought'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; args: unknown; result: unknown; ok: boolean }

interface StoredPart {
  text?: string
  thought?: boolean
  functionCall?: { id?: string; name?: string; args?: unknown }
  functionResponse?: { id?: string; name?: string; response?: Record<string, unknown> }
}

/** Reads the stored model messages of a turn. Text equal to the reply is left out, because the page shows that itself. */
export function turnSteps(contents: unknown, reply: string): TurnStep[] {
  const steps: TurnStep[] = []
  const waiting: { id?: string; name?: string; step: Extract<TurnStep, { kind: 'tool' }> }[] = []
  for (const content of Array.isArray(contents) ? contents as { role?: string; parts?: StoredPart[] }[] : []) {
    for (const part of content?.parts ?? []) {
      if (part.functionCall) {
        const { id, name = '?', args } = part.functionCall
        const step = { kind: 'tool' as const, name, args, result: undefined as unknown, ok: true }
        waiting.push({ id, name, step })
        steps.push(step)
      } else if (part.functionResponse) {
        const res = part.functionResponse
        const i = waiting.findIndex((w) => (res.id ? w.id === res.id : w.name === res.name))
        if (i < 0) continue
        const { step } = waiting.splice(i, 1)[0]!
        step.result = res.response
        step.ok = !res.response?.error && (res.response?.output as { ok?: unknown } | null | undefined)?.ok !== false
      } else if (content.role === 'model' && part.text?.trim()) {
        if (part.thought) steps.push({ kind: 'thought', text: part.text.replaceAll('**', '').trim() }) // Gemini puts a bold title on top
        else if (part.text.trim() !== reply.trim()) steps.push({ kind: 'text', text: part.text.trim() })
      }
    }
  }
  return steps
}
