/**
 * Markers the model can write in its answer instead of retyping stored content. The harness replaces them, so the
 * content is exact, costs no output tokens and can be longer than the model could write:
 *   {{result:t0.r1}}   {{result:t0.r1#rows.0.name}}   {{memory:key}}   {{file:report.md}}   with |table, |csv or |json
 */
export interface PlaceholderSources {
  /** JSON of a stored tool result, as the harness keeps it: { output } or { error }. */
  result: (key: string) => Promise<string | null>
  memory: (key: string) => string | undefined
  /** null when it does not exist or is too large. Absent when the agent has no files. */
  file?: (path: string) => Promise<string | null>
}

const MARKER = /\{\{\s*(result|tool|memory|file):([^{}|#\n]+)(?:#([^{}|\n]+))?(?:\|\s*(json|csv|table)\s*)?\}\}/g
/** Anything that looks like one of ours but is written wrong. */
const LOOSE = /\{\{\s*(?:result|tool|memory|file)\b[^{}\n]*\}\}/g

type Format = 'json' | 'csv' | 'table'

export async function expandPlaceholders(text: string, sources: PlaceholderSources): Promise<{ text: string; unresolved: string[] }> {
  const unresolved = new Set<string>()
  const out: string[] = []
  let at = 0
  // One pass over the model's text: markers inside inserted content are left alone.
  for (const m of text.matchAll(MARKER)) {
    const value = await lookUp(m[1]!, m[2]!.trim(), m[3]?.trim(), sources)
    out.push(outside(text.slice(at, m.index), unresolved))
    if (value === undefined) unresolved.add(m[0])
    out.push(value === undefined ? m[0] : format(value, m[4] as Format | undefined))
    at = m.index + m[0].length
  }
  out.push(outside(text.slice(at), unresolved))
  return { text: out.join(''), unresolved: [...unresolved] }
}

function outside(text: string, unresolved: Set<string>): string {
  for (const m of text.match(LOOSE) ?? []) unresolved.add(m)
  return text
}

async function lookUp(kind: string, key: string, path: string | undefined, sources: PlaceholderSources): Promise<unknown> {
  let value: unknown
  if (kind === 'memory') value = sources.memory(key)
  else if (kind === 'file') value = (await sources.file?.(key)) ?? undefined
  else {
    const json = await sources.result(key)
    if (json === null) return undefined
    value = parse(json)
    if (!isObject(value) || !Object.hasOwn(value, 'output')) return undefined // an error is not something to show
    value = value.output
  }
  if (!path) return value ?? undefined
  if (typeof value === 'string') value = parse(value)
  for (const name of path.split('.')) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, name)) return undefined
    value = (value as Record<string, unknown>)[name]
  }
  return value ?? undefined
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function rowsOf(value: unknown): { columns: string[]; rows: string[][] } | null {
  const list = Array.isArray(value) ? value : isObject(value) ? [value] : null
  if (!list?.length || !list.every(isObject)) return null
  const columns = [...new Set(list.flatMap((r) => Object.keys(r)))]
  return { columns, rows: list.map((r) => columns.map((c) => cell(r[c]))) }
}

const cell = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))

function format(value: unknown, as: Format | undefined): string {
  if (as && typeof value === 'string') value = parse(value)
  const table = as === 'json' ? null : rowsOf(value)
  if (table && as === 'csv') {
    const quote = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
    return [table.columns, ...table.rows].map((r) => r.map(quote).join(',')).join('\n')
  }
  // A list of records reads best as a table, also when no format was asked for.
  if (table && (as === 'table' || Array.isArray(value))) {
    const line = (r: string[]) => `| ${r.map((s) => s.replace(/\|/g, '\\|').replace(/\s*\r?\n\s*/g, ' ')).join(' | ')} |`
    return `\n\n${[line(table.columns), line(table.columns.map(() => '---')), ...table.rows.map(line)].join('\n')}\n\n`
  }
  if (typeof value === 'object') return `\n\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\`\n\n`
  return String(value)
}
