import type { H3Event } from 'h3'
import { CHECKIN_MARKER } from '../agent/levi'
import { nothingToReview, writeReview, type ReviewData, type ReviewReport } from '../agent/review'
import { classifyLlmError } from '../harness'
import { checkAiLimits, withUsage } from './ai-usage'
import { loadProfileNames, redactText } from './agent-issues'
import { serverConfig } from './config'
import { dutchDay } from './daily'
import { useDb } from './db'
import { errorText, logError } from './error-log'

// Once a day somebody's first action starts the review in the background (server/middleware/review.ts); the admin can
// also start it by hand. State and reports are one row in app_config.

const KEY = 'levi_review'
const RUN_MS = 3 * 60_000
const RETRY_MS = 6 * 60 * 60_000
const FIRST_DAYS = 7
const MAX_TURNS = 40
const MAX_ISSUES = 30
const KEEP_REPORTS = 14

export interface ReviewState {
  /** Last Dutch day that was reviewed. */
  day?: string
  /** Everything up to here is reviewed. */
  reviewedTo?: string
  /** A run is busy until then (ms). It ends by itself when the server stopped halfway. */
  claimedUntil?: number
  /** After a failure: not again by itself before then (ms). */
  retryAt?: number
  lastError?: string
  /** Newest first. */
  reports?: ReviewReport[]
}

export async function loadReviewState(): Promise<ReviewState> {
  const rows = await useDb()`SELECT value FROM app_config WHERE key = ${KEY}`
  return (rows[0]?.value as ReviewState | undefined) ?? {}
}

/** One statement decides who runs it, so two students at the same moment cannot start it twice. */
async function claim(day: string, byHand: boolean): Promise<ReviewState | null> {
  const now = Date.now()
  const rows = await useDb()`
    INSERT INTO app_config (key, value) VALUES (${KEY}, jsonb_build_object('claimedUntil', ${now + RUN_MS}::bigint))
    ON CONFLICT (key) DO UPDATE SET value = app_config.value || jsonb_build_object('claimedUntil', ${now + RUN_MS}::bigint)
      WHERE COALESCE((app_config.value->>'claimedUntil')::bigint, 0) <= ${now}::bigint
        AND (${byHand}::boolean OR (COALESCE(app_config.value->>'day', '') < ${day}::text AND COALESCE((app_config.value->>'retryAt')::bigint, 0) <= ${now}::bigint))
    RETURNING value`
  return (rows[0]?.value as ReviewState | undefined) ?? null
}

async function loadReviewData(since: string, until: string): Promise<ReviewData> {
  const sql = useDb()
  const [totals, turns, issues, issueCounts, errorCounts] = await Promise.all([
    sql`SELECT COUNT(DISTINCT session_id)::int AS chats, COUNT(*) FILTER (WHERE user_text <> ${CHECKIN_MARKER})::int AS messages,
          COUNT(*) FILTER (WHERE user_text = ${CHECKIN_MARKER})::int AS checkins
        FROM agent_turns WHERE created_at > ${since}::timestamptz AND created_at <= ${until}::timestamptz`,
    sql`SELECT user_text, reply, contents FROM agent_turns
        WHERE created_at > ${since}::timestamptz AND created_at <= ${until}::timestamptz ORDER BY created_at DESC LIMIT ${MAX_TURNS}`,
    sql`SELECT category, severity, summary, student_message, levi_reply FROM agent_issues
        WHERE created_at > ${since}::timestamptz AND created_at <= ${until}::timestamptz ORDER BY severity DESC, id DESC LIMIT ${MAX_ISSUES}`,
    sql`SELECT category, COUNT(*)::int AS count FROM agent_issues
        WHERE created_at > ${since}::timestamptz AND created_at <= ${until}::timestamptz GROUP BY 1 ORDER BY 2 DESC`,
    sql`SELECT source, COALESCE(code, 'unknown') AS code, COUNT(*)::int AS count FROM app_errors
        WHERE created_at > ${since}::timestamptz AND created_at <= ${until}::timestamptz AND source LIKE 'ai\\_%' GROUP BY 1, 2 ORDER BY 3 DESC`
  ])
  return { since, until, ...totals[0], turns, issues, issueCounts, errorCounts } as unknown as ReviewData
}

export type ReviewOutcome = 'done' | 'nothing_new' | 'not_now' | 'over_budget' | 'failed'

export async function runReview(event: H3Event, { byHand = false } = {}): Promise<ReviewOutcome> {
  const { geminiApiKey } = serverConfig()
  if (!geminiApiKey) return 'failed'
  if ((await checkAiLimits(null)).overBudget) return 'over_budget'
  const day = dutchDay()
  const state = await claim(day, byHand)
  if (!state) return 'not_now'
  const save = (fields: ReviewState) => useDb()`UPDATE app_config SET value = value || ${JSON.stringify({ claimedUntil: 0, ...fields })}::jsonb WHERE key = ${KEY}`
  try {
    const until = new Date().toISOString()
    const data = await loadReviewData(state.reviewedTo ?? new Date(Date.now() - FIRST_DAYS * 86_400_000).toISOString(), until)
    if (nothingToReview(data)) {
      await save({ day, reviewedTo: until, retryAt: 0, lastError: '' })
      return 'nothing_new'
    }
    const names = await loadProfileNames()
    // One call, no retries behind the scenes: a failure waits for the next try.
    const report = await withUsage({ apiKey: geminiApiKey, feature: 'daily_review', maxRetries: 0 }, (client) => writeReview(client, data, (text) => redactText(text, names, 2000)))
    await save({ day, reviewedTo: until, retryAt: 0, lastError: '', reports: [report, ...(state.reports ?? [])].slice(0, KEEP_REPORTS) })
    return 'done'
  } catch (err) {
    const e = classifyLlmError(err)
    void logError({ source: 'ai_review', route: event.path.split('?')[0], method: event.method, status: e.status ?? null, code: e.code, message: e.message }, { event, background: !byHand })
    await save({ retryAt: Date.now() + RETRY_MS, lastError: e.code })
    return 'failed'
  }
}

/** When this server instance looks again; the database is asked at most once per half hour. */
let nextLook = 0
let lookedOn = ''

/** Starts the review when today's is not done yet. Never delays or breaks the request it comes with. */
export function reviewIfNewDay(event: H3Event): void {
  const day = dutchDay()
  if (day === lookedOn && Date.now() < nextLook) return
  lookedOn = day
  nextLook = Date.now() + 30 * 60_000
  const work = runReview(event).catch((err) => {
    return logError({ source: 'ai_review', code: 'could_not_run', message: errorText(err) }, { event, background: true })
  })
  try {
    event.waitUntil(work)
  } catch {
    // not supported on this runtime; the work just runs on
  }
}
