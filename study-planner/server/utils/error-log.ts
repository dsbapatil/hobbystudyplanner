// Developer-only error log (table app_errors). Privacy: NEVER pass user text, names, notes, PINs,
// cookies, request bodies or env values. Messages are scrubbed and truncated defensively.

export interface ErrorEntry {
  source: string
  route?: string | null
  method?: string | null
  status?: number | null
  code?: string | null
  message?: string | null
  detail?: Record<string, unknown> | null
  profileId?: number | null
}

type SqlTag = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>

export interface LogErrorOptions {
  /** Marks the request as logged and lets the platform keep the insert alive after the response. */
  event?: { context: Record<string, any>; waitUntil?: (p: Promise<unknown>) => void } | null
  /** The request itself goes on: keep it open for its own errors. The insert is still kept alive. */
  background?: boolean
  /** Injectable for tests. */
  db?: () => SqlTag
  random?: () => number
}

export const MESSAGE_MAX = 500
const INSERT_TIMEOUT_MS = 2_000
const RETENTION_DAYS = 30
const PRUNE_PROBABILITY = 0.01

/** Truncates and strips API keys, emails and long digit runs. */
export function scrubMessage(input: unknown, max = MESSAGE_MAX): string {
  let s = typeof input === 'string' ? input : input instanceof Error ? input.message : String(input ?? '')
  s = s
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[key]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [key]')
    .replace(/\b(api[_-]?key|key|token|secret|password|pin|apikey)(["']?\s*[=:]\s*["']?)[^\s&"',}]+/gi, '$1$2[key]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\d{6,}/g, '[num]')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > max ? s.slice(0, max) : s
}

/** An error as text for `message`. */
export const errorText = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

function cut(v: string | null | undefined, max: number): string | null {
  return v ? v.slice(0, max) : null
}

async function defaultDb(): Promise<SqlTag> {
  const { useDb } = await import('./db')
  return useDb() as unknown as SqlTag
}

async function insert(entry: ErrorEntry, opts: LogErrorOptions): Promise<void> {
  const sql = opts.db ? opts.db() : await defaultDb()
  const detail = entry.detail ? JSON.stringify(entry.detail).slice(0, 2000) : null
  await sql`INSERT INTO app_errors (source, route, method, status, code, message, detail, profile_id)
    VALUES (${cut(entry.source, 32) ?? 'unknown'}, ${cut(entry.route, 128)}, ${cut(entry.method, 8)}, ${entry.status ?? null},
      ${cut(entry.code, 64)}, ${entry.message ? scrubMessage(entry.message) : null}, ${detail}::jsonb, ${entry.profileId ?? null})`
  if (((opts.random ?? Math.random)()) < PRUNE_PROBABILITY) {
    await sql`DELETE FROM app_errors WHERE created_at < NOW() - make_interval(days => ${RETENTION_DAYS})`
  }
}

/** Fire-and-forget. Never throws, never rejects, gives up after a short timeout. */
export function logError(entry: ErrorEntry, opts: LogErrorOptions = {}): Promise<void> {
  try {
    if (opts.event && !opts.background) opts.event.context.errorLogged = true
    const work = Promise.race([
      insert(entry, opts),
      new Promise<void>((_, rej) => setTimeout(() => rej(new Error('error log timeout')), INSERT_TIMEOUT_MS).unref?.())
    ]).catch((err) => {
      console.warn('[error-log] could not store error:', scrubMessage(err))
    })
    try {
      opts.event?.waitUntil?.(work)
    } catch {
      // not supported on this runtime
    }
    return work
  } catch (err) {
    console.warn('[error-log] failed:', scrubMessage(err))
    return Promise.resolve()
  }
}
