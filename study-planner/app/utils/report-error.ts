// Sends browser errors to the developer log (table app_errors): at most 20 per page load, each message once.
// Never pass page content or anything the student typed. ApiErrors are skipped: the server logs its own failures,
// and useApi reports the ones the server cannot know about.

export type ClientErrorKind = 'vue' | 'unhandledrejection' | 'error' | 'caught' | 'network' | 'bad_reply' | 'stream' | 'render'

const MAX_REPORTS = 20
const RETRY_MS = 30_000
const MAX_TRIES = 5

const seen = new Set<string>()

export function reportClientError(kind: ClientErrorKind, err: unknown): void {
  if (typeof window === 'undefined') return
  try {
    const e = err as { name?: unknown; message?: unknown } | null | undefined
    if (e?.name === 'ApiError') return
    const raw = typeof err === 'string' ? err : typeof e?.message === 'string' ? e.message : ''
    const message = (raw || 'unknown error').slice(0, 300)
    if (seen.size >= MAX_REPORTS || seen.has(message)) return
    seen.add(message)
    void deliver({ message, kind, route: window.location.pathname.slice(0, 128) }, 1)
  } catch {
    // reporting must never throw
  }
}

/** Without a connection the report cannot arrive either, so it is tried again for a while. */
async function deliver(body: { message: string; kind: ClientErrorKind; route: string }, tries: number): Promise<void> {
  try {
    await $fetch('/api/errors/client', { method: 'POST', body })
  } catch (e) {
    const answered = Boolean((e as { statusCode?: number } | null)?.statusCode)
    if (!answered && tries < MAX_TRIES) setTimeout(() => void deliver(body, tries + 1), RETRY_MS)
  }
}
