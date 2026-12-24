/**
 * Converts between the harness's history (Gemini `Content[]`, which is what the store keeps) and the
 * steps of the Gemini Interactions API. Only `geminiClient` uses this; the rest of the harness never sees steps.
 *
 * Thought signatures (checked against the live API):
 * - The Interactions API puts the signature on a `thought` step in front of the model's function calls and text.
 * - Within the current turn (after the last user message) a function call sent back without that thought step
 *   is rejected with 400 "missing thought_signature". Earlier turns are not checked.
 * - Signatures from the older generateContent API sit on the part itself (usually the first functionCall part).
 *   They are accepted by the Interactions API, so they become a thought step too.
 * Here a signature becomes a `{ thought: true, thoughtSignature }` part and back, untouched and in its place.
 * Thought summaries (text) are output only: they are kept for people to read (debug logs, `keepThoughts`) but never sent back; the API ignores them as input.
 */
import type { Content, FunctionDeclaration, Interactions, Part } from '@google/genai'

type Step = Interactions.Step
type Media = Interactions.Content

export interface StepUsage {
  inputTokens: number
  cachedTokens: number
  outputTokens: number
  thoughtTokens: number
}

/** The harness history as Interactions input steps. */
export function contentsToSteps(contents: Content[]): Step[] {
  const steps: Step[] = []
  // Older stored calls may lack ids; the matching responses then get the same made-up id.
  const pendingIds = new Map<string, string[]>()
  let made = 0

  for (const content of contents) {
    const parts = content.parts ?? []
    if (content.role === 'model') {
      let output: Media[] = []
      const flush = () => {
        if (output.length) steps.push({ type: 'model_output', content: output })
        output = []
      }
      for (const part of parts) {
        if (part.thought) {
          flush()
          if (part.thoughtSignature) steps.push({ type: 'thought', signature: part.thoughtSignature })
          continue
        }
        if (part.thoughtSignature) {
          flush()
          steps.push({ type: 'thought', signature: part.thoughtSignature })
        }
        if (part.functionCall) {
          flush()
          const name = part.functionCall.name ?? ''
          const id = part.functionCall.id || `call_${++made}`
          if (!part.functionCall.id) pendingIds.set(name, [...(pendingIds.get(name) ?? []), id])
          steps.push({ type: 'function_call', id, name, arguments: part.functionCall.args ?? {} })
        } else if (part.text) {
          output.push({ type: 'text', text: part.text })
        }
      }
      flush()
      continue
    }

    let input: Media[] = []
    const flush = () => {
      if (input.length) steps.push({ type: 'user_input', content: input })
      input = []
    }
    for (const part of parts) {
      if (part.functionResponse) {
        flush()
        const name = part.functionResponse.name ?? ''
        const id = part.functionResponse.id || pendingIds.get(name)?.shift() || `call_${++made}`
        steps.push({ type: 'function_result', call_id: id, name, result: (part.functionResponse.response ?? {}) as Record<string, unknown> })
      } else if (part.text) {
        input.push({ type: 'text', text: part.text })
      } else if (part.inlineData?.data) {
        input.push(media(part.inlineData.mimeType ?? 'application/octet-stream', part.inlineData.data))
      }
    }
    flush()
  }
  return steps
}

function media(mimeType: string, data: string): Media {
  const mime_type = mimeType as never
  if (mimeType.startsWith('image/')) return { type: 'image', data, mime_type }
  if (mimeType.startsWith('audio/')) return { type: 'audio', data, mime_type }
  if (mimeType.startsWith('video/')) return { type: 'video', data, mime_type }
  return { type: 'document', data, mime_type }
}

/** The steps the model produced, as one model `Content` (signatures kept in place). */
export function stepsToContent(steps: readonly Step[]): Content {
  const parts: Part[] = []
  for (const step of steps) {
    if (step.type === 'thought') {
      const summary = (step.summary ?? []).flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n')
      if (step.signature || summary) parts.push({ thought: true, ...(step.signature ? { thoughtSignature: step.signature } : {}), ...(summary ? { text: summary } : {}) })
    } else if (step.type === 'function_call') {
      parts.push({ functionCall: { id: step.id, name: step.name, args: step.arguments ?? {} } })
    } else if (step.type === 'model_output') {
      for (const c of step.content ?? []) if (c.type === 'text' && c.text) parts.push({ text: c.text })
    }
  }
  return { role: 'model', parts }
}

/**
 * Puts the events of a streamed interaction together into the same shape a normal call returns.
 * `onText` gets the answer text as it arrives, never the model's thinking.
 */
export async function collectStream(
  events: AsyncIterable<Interactions.InteractionSSEEvent>, onText: (delta: string) => void, onEvent: () => void
): Promise<{ steps: Step[]; status: string | undefined; usage: Interactions.Usage | undefined }> {
  const steps = new Map<number, Step>()
  const args = new Map<number, string>()
  const text = (step: Step, delta: string) => {
    if (step.type !== 'model_output' || !delta) return
    const last = step.content?.at(-1)
    step.content = last?.type === 'text' ? [...step.content!.slice(0, -1), { ...last, text: last.text + delta }] : [...(step.content ?? []), { type: 'text', text: delta }]
    onText(delta)
  }
  let done: { status?: string; usage?: Interactions.Usage } | undefined
  for await (const e of events) {
    onEvent()
    if (e.event_type === 'error') {
      const code = Number(e.error?.code)
      throw Object.assign(new Error(e.error?.message ?? 'The stream failed'), code >= 400 && code < 600 ? { status: code } : {})
    }
    if (e.event_type === 'step.start') {
      const step = { ...e.step } as Step
      steps.set(e.index, step)
      if (step.type === 'model_output') for (const c of step.content ?? []) if (c.type === 'text') onText(c.text)
    } else if (e.event_type === 'step.delta') {
      const step = steps.get(e.index)
      const d = e.delta
      if (!step) continue
      if (d.type === 'text') text(step, d.text)
      else if (d.type === 'arguments_delta') args.set(e.index, (args.get(e.index) ?? '') + (d.arguments ?? ''))
      else if (d.type === 'thought_signature' && step.type === 'thought') step.signature = (step.signature ?? '') + (d.signature ?? '')
      else if (d.type === 'thought_summary' && step.type === 'thought' && d.content?.type === 'text') step.summary = [...(step.summary ?? []), d.content]
    } else if (e.event_type === 'interaction.completed') {
      done = e.interaction as typeof done
    }
  }
  if (!done) throw new Error('network: the stream ended before the answer was complete')
  const out: Step[] = []
  for (const [index, step] of [...steps].sort(([a], [b]) => a - b)) {
    const json = args.get(index)
    if (step.type === 'function_call' && json) {
      try {
        step.arguments = JSON.parse(json)
      } catch {
        if (done.status !== 'incomplete') throw new Error('network: a tool call arrived damaged')
        continue // the output limit was reached halfway through the call
      }
    }
    out.push(step)
  }
  return { steps: out, status: done.status, usage: done.usage }
}

/** generateContent-style finish reason for an interaction status. */
export function finishReasonOf(status: string | undefined): string | undefined {
  if (!status) return undefined
  if (status === 'completed' || status === 'requires_action') return 'STOP'
  if (status === 'incomplete') return 'MAX_TOKENS'
  return status.toUpperCase()
}

export function toInteractionTool(d: FunctionDeclaration): Interactions.Tool {
  return { type: 'function', name: d.name ?? '', ...(d.description ? { description: d.description } : {}), parameters: d.parametersJsonSchema ?? d.parameters ?? { type: 'object', properties: {} } }
}

export function usageOf(usage: Interactions.Usage | undefined): StepUsage | undefined {
  if (!usage) return undefined
  return {
    inputTokens: usage.total_input_tokens ?? 0,
    cachedTokens: usage.total_cached_tokens ?? 0,
    outputTokens: usage.total_output_tokens ?? 0,
    thoughtTokens: usage.total_thought_tokens ?? 0
  }
}
