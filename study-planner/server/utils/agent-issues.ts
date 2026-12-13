// Developer-only log of non-technical agent problems (table agent_issues).
// Privacy: no profile id. Student/Levi messages are stored with profile names redacted and secrets scrubbed.
import { scrubMessage } from './error-log'

export const ISSUE_CATEGORIES = [
  'could_not_help', 'misunderstood', 'student_frustrated', 'student_confused', 'wrong_or_bad_plan',
  'out_of_scope', 'repeated_request', 'proposal_rejected', 'other'
] as const
export type IssueCategory = (typeof ISSUE_CATEGORIES)[number]

/** Categories Levi may self-report (the other two are detected by code). */
export const LEVI_ISSUE_CATEGORIES = [
  'could_not_help', 'misunderstood', 'student_frustrated', 'student_confused', 'wrong_or_bad_plan', 'out_of_scope', 'other'
] as const

export interface AgentIssue {
  source: 'levi' | 'signal'
  category: IssueCategory
  severity?: number
  summary?: string | null
  intent?: string | null
  tools?: string[] | null
  promptVersion?: string | null
  locale?: string | null
  detail?: Record<string, unknown> | null
  studentMessage?: string | null
  leviReply?: string | null
  /** Profile names (current + all others) to redact from every stored text. */
  names?: string[]
}

type SqlTag = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>
export interface LogIssueOptions {
  event?: { waitUntil?: (p: Promise<unknown>) => void } | null
  db?: () => SqlTag
  random?: () => number
}

export const SUMMARY_MAX = 240
export const TEXT_MAX = 1000
export const PREVIOUS_MAX = 500

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Replaces profile names (full name and each word >= 2 chars) and self-introductions with [name], then scrubs secrets. */
export function redactText(input: unknown, names: string[] = [], max = TEXT_MAX): string {
  let s = typeof input === 'string' ? input : ''
  const words = new Set<string>()
  for (const n of names) {
    const full = (n ?? '').trim()
    if (full.length >= 2) words.add(full)
    for (const w of full.split(/\s+/)) if (w.length >= 2) words.add(w)
  }
  for (const w of [...words].sort((a, b) => b.length - a.length)) {
    s = s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, 'giu'), '[name]')
  }
  s = s
    .replace(/\b(my name is|ik heet|mijn naam is)\s+[\p{L}'-]+/giu, '$1 [name]')
  return scrubMessage(s, max)
}
const RETENTION_DAYS = 90
const PRUNE_PROBABILITY = 0.01
const INSERT_TIMEOUT_MS = 2_000

/** Scrub a Levi-written summary: secrets/emails/numbers, introductions of names, quoted text, length. */
export function scrubIssueSummary(input: unknown, names: string[] = []): string {
  const s = redactText(input, names, 1000)
    .replace(/\b(my name is|i am called|i'm called|call me|ik heet|mijn naam is|noem me)\s+[^\s,.;:!?]+(\s+[A-Z][^\s,.;:!?]*)?/gi, '$1 [name]')
    .replace(/["“”‘][^"“”’]{25,}["“”’]/g, '[quote]')
  return s.length > SUMMARY_MAX ? s.slice(0, SUMMARY_MAX) : s
}

export const clampSeverity = (n: unknown): number => {
  const v = Math.round(Number(n))
  return Number.isFinite(v) ? Math.min(3, Math.max(1, v)) : 1
}

const tokens = (s: string) =>
  new Set(s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean))

/** Token Jaccard similarity of two messages (case/punctuation-insensitive). 0 when either is empty. */
export function messageSimilarity(a: string, b: string): number {
  const A = tokens(a)
  const B = tokens(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const t of A) if (B.has(t)) inter++
  return inter / (A.size + B.size - inter)
}

/** True when `message` is nearly identical to one of the last 2 user messages in `history`. */
export function isRepeatedRequest(message: string, history: Array<{ role: string; text: string }> | undefined, threshold = 0.8): boolean {
  const prev = (history ?? []).filter((m) => m.role === 'user').slice(-2)
  return prev.some((m) => messageSimilarity(message, m.text) >= threshold)
}

async function insert(i: AgentIssue, opts: LogIssueOptions): Promise<void> {
  const sql = opts.db ? opts.db() : ((await import('./db')).useDb() as unknown as SqlTag)
  const cut = (v: string | null | undefined, n: number) => (v ? v.slice(0, n) : null)
  const names = i.names ?? []
  const summary = i.summary ? scrubIssueSummary(i.summary, names) : null
  const d = i.detail ? { ...i.detail } : null
  if (d && typeof d.previousMessage === 'string') d.previousMessage = redactText(d.previousMessage, names, PREVIOUS_MAX)
  const detail = d ? JSON.stringify(d).slice(0, 1500) : null
  const msg = i.studentMessage ? redactText(i.studentMessage, names, TEXT_MAX) : null
  const reply = i.leviReply ? redactText(i.leviReply, names, TEXT_MAX) : null
  const tools = (i.tools ?? []).slice(0, 12).map((t) => t.slice(0, 40))
  await sql`INSERT INTO agent_issues (source, category, severity, summary, intent, tools, prompt_version, locale, detail, student_message, levi_reply)
    VALUES (${i.source}, ${i.category}, ${clampSeverity(i.severity)}, ${summary}, ${cut(i.intent, 32)}, ${tools},
      ${cut(i.promptVersion, 32)}, ${cut(i.locale, 2)}, ${detail}::jsonb, ${msg}, ${reply})`
  if ((opts.random ?? Math.random)() < PRUNE_PROBABILITY) {
    await sql`DELETE FROM agent_issues WHERE created_at < NOW() - make_interval(days => ${RETENTION_DAYS})`
  }
}

/** Fire-and-forget. Never throws, never rejects, gives up after a short timeout. */
export function logAgentIssue(issue: AgentIssue, opts: LogIssueOptions = {}): Promise<void> {
  try {
    if (!(ISSUE_CATEGORIES as readonly string[]).includes(issue.category)) return Promise.resolve()
    const work = Promise.race([
      insert(issue, opts),
      new Promise<void>((_, rej) => setTimeout(() => rej(new Error('agent issue log timeout')), INSERT_TIMEOUT_MS).unref?.())
    ]).catch((err) => {
      console.warn('[agent-issues] could not store issue:', scrubMessage(err))
    })
    try {
      opts.event?.waitUntil?.(work)
    } catch {
      // not supported on this runtime
    }
    return work
  } catch (err) {
    console.warn('[agent-issues] failed:', scrubMessage(err))
    return Promise.resolve()
  }
}

/** All profile names (cheap SELECT) plus the current one, for redaction. Never throws. */
export async function loadProfileNames(current?: string): Promise<string[]> {
  const names = new Set<string>(current ? [current] : [])
  try {
    const sql = (await import('./db')).useDb() as unknown as (s: TemplateStringsArray) => Promise<Array<{ name: string }>>
    for (const r of await sql`SELECT name FROM student_profile`) if (r.name) names.add(r.name)
  } catch {
    // redaction still uses the current name
  }
  return [...names]
}
