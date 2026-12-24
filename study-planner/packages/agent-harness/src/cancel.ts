/** Thrown inside the harness when the caller's signal is aborted. `send` turns it into status "cancelled". */
export class Cancelled extends Error {
  constructor() {
    super('Cancelled')
    this.name = 'Cancelled'
  }
}

/** Stops waiting for `work` as soon as the signal is aborted, also when the work itself ignores the signal. */
export async function orCancelled<T>(work: () => T | Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return await work()
  if (signal.aborted) throw new Cancelled()
  let stop = () => {}
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(new Cancelled())
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([work(), cancelled])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}
