/**
 * Passes the model's text on while it is written. Text that turns out not to be the answer (words before a tool call,
 * an answer that is held back or rewritten) is taken back with a reset. Rule for the caller: everything since the last
 * reset, joined, is what to show; when the message is done it equals the text of the result.
 */
export type TextEvent = { type: 'delta'; text: string } | { type: 'reset' }

export type TextStream = ReturnType<typeof createTextStream>

/** A marker that is still being written; longer than this it is ordinary text. */
const MAX_OPEN_MARKER = 300

export function createTextStream(onText: ((e: TextEvent) => void) | undefined, expand?: (text: string) => Promise<string>) {
  let buffer = ''
  let shown = ''
  let work: Promise<void> = Promise.resolve()

  const emit = (e: TextEvent) => {
    try {
      onText?.(e)
    } catch {
      /* the caller's display must not break the run */
    }
  }
  const add = (text: string) => {
    // The result is trimmed, so white space at the start is skipped and at the end it waits for what follows.
    if (!shown) text = text.trimStart()
    const end = text.trimEnd().length
    buffer = text.slice(end) + buffer
    if (!end) return
    shown += text.slice(0, end)
    emit({ type: 'delta', text: text.slice(0, end) })
  }
  const reset = () => {
    buffer = ''
    if (shown) emit({ type: 'reset' })
    shown = ''
  }
  const queue = (step: () => void | Promise<void>) => {
    if (onText) work = work.then(step)
  }

  return {
    active: Boolean(onText),
    /** A new model call starts: what was shown so far was not the answer. */
    begin: () => queue(reset),
    push: (delta: string) => queue(async () => {
      buffer += delta
      // Hold back a marker until it is complete: "{", "{{" or "{{result:t0" at the end.
      let cut = buffer.length
      if (expand) {
        const open = buffer.lastIndexOf('{{')
        if (open >= 0 && !buffer.includes('}}', open) && buffer.length - open < MAX_OPEN_MARKER) cut = open
        else if (buffer.endsWith('{')) cut = buffer.length - 1
      }
      const ready = buffer.slice(0, cut)
      buffer = buffer.slice(cut)
      if (ready) add(expand ? await expand(ready) : ready)
    }),
    /** Makes sure that what was shown is exactly `text`. */
    finish: async (text: string) => {
      queue(() => {
        if (!text.startsWith(shown)) reset()
        const rest = text.slice(shown.length)
        buffer = ''
        shown = text
        if (rest) emit({ type: 'delta', text: rest })
      })
      await work
    },
    /** Waits for what is queued, so nothing arrives after `send` has returned. */
    settle: () => work
  }
}
