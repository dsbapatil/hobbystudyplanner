// Structured visual notebook blocks stored inside study_items.notes (JSON).
// Backward-compatible with legacy plain-text notes.
import type { ScheduleSnapshot, StudyItem, Topic } from '../types/planner'
import { isStudyTopic } from './workload'

export type NoteBlock =
  | { id: string; type: 'text'; html: string }
  | { id: string; type: 'formula'; latex: string; label?: string }
  | { id: string; type: 'diagram'; code: string; label?: string }

/** New text for a note that Levi prepared. The notebook shows it; only the student saves it. */
export interface NoteDraft {
  taskId?: number
  topicId?: number
  blocks: NoteBlock[]
}

/** Longest note that can be saved, in characters of its stored form. */
export const MAX_NOTE_CHARS = 20_000

/** Room the AI summary of a revision note gets, on top of the student's own text. */
export const MAX_SUMMARY_CHARS = 8_000
/** Longest stored note of a task: the student's own text plus the AI summary. */
export const MAX_STORED_NOTE_CHARS = MAX_NOTE_CHARS + MAX_SUMMARY_CHARS

/** The part of a revision note the AI writes from the topic notes. Kept apart, so an update never touches the student's own text. */
export interface NoteSummary {
  /** Fingerprint of the topic notes it was made from; another one means it is out of date. */
  from: string
  blocks: NoteBlock[]
}

interface StoredNotes {
  v: 1
  blocks: NoteBlock[]
  summary?: NoteSummary
}

const ALLOWED_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'mark', 'h2', 'h3', 'p', 'br', 'ul', 'ol', 'li', 'div', 'span'])

/** Marker colours for highlighted text: `<mark class="hl-yellow">`. The only attribute that is kept. */
export const MARKER_COLORS = ['yellow', 'green', 'pink', 'blue'] as const

export function makeBlockId(): string {
  return `b_${Math.random().toString(36).slice(2, 9)}`
}

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Strips unsafe tags and all attributes (except a known marker colour) from rich-text HTML. */
export function sanitizeNoteHtml(html: string): string {
  if (!html) return ''
  // Remove script/style blocks entirely.
  const withoutScripts = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  return withoutScripts.replace(/<\/?([a-z0-9]+)(\s[^>]*)?>/gi, (match, tag: string, attrs?: string) => {
    const lower = tag.toLowerCase()
    if (!ALLOWED_TAGS.has(lower)) return ''
    if (match.startsWith('</')) return `</${lower}>`
    if (lower === 'br') return '<br>'
    if (lower === 'mark') {
      const color = /\bclass\s*=\s*["']?hl-([a-z]+)/i.exec(attrs ?? '')?.[1]?.toLowerCase()
      if (color && (MARKER_COLORS as readonly string[]).includes(color)) return `<mark class="hl-${color}">`
    }
    return `<${lower}>`
  })
}

export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li|h2|h3)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function toBlock(b: NoteBlock): NoteBlock {
  const id = typeof b.id === 'string' && b.id ? b.id : makeBlockId()
  if (b.type === 'formula') return { id, type: 'formula', latex: String(b.latex ?? ''), label: b.label ? String(b.label) : '' }
  if (b.type === 'diagram') return { id, type: 'diagram', code: String(b.code ?? ''), label: b.label ? String(b.label) : '' }
  return { id, type: 'text', html: sanitizeNoteHtml(String((b as { html?: string }).html ?? '')) }
}

/** The AI summary in a revision note, or null. */
export function noteSummary(raw: string | null | undefined): NoteSummary | null {
  const text = (raw ?? '').trim()
  if (!text.startsWith('{')) return null
  try {
    const parsed = JSON.parse(text) as Partial<StoredNotes>
    if (parsed.v !== 1 || !Array.isArray(parsed.summary?.blocks) || !parsed.summary.blocks.length) return null
    return { from: String(parsed.summary.from ?? ''), blocks: parsed.summary.blocks.map(toBlock) }
  } catch {
    return null
  }
}

/** The student's own part of a note. The AI summary of a revision note is not in it: see noteSummary. */
export function parseNoteBlocks(raw: string | null | undefined): NoteBlock[] {
  const text = (raw ?? '').trim()
  if (!text) return [{ id: makeBlockId(), type: 'text', html: '' }]

  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Partial<StoredNotes>
      if (parsed.v === 1 && Array.isArray(parsed.blocks) && (parsed.blocks.length > 0 || parsed.summary)) {
        return parsed.blocks.length ? parsed.blocks.map(toBlock) : [emptyText()]
      }
    } catch {
      // Fall through to plain text.
    }
  }

  return [{ id: makeBlockId(), type: 'text', html: escapeHtml(text).replace(/\r?\n/g, '<br>') }]
}

const emptyText = (): NoteBlock => ({ id: makeBlockId(), type: 'text', html: '' })

/**
 * Keeps a text box before, between and after formulas and diagrams, so there is always somewhere to type around
 * them. Two text boxes next to each other (left after removing a formula between them) become one again.
 */
export function withTextAround(blocks: NoteBlock[]): NoteBlock[] {
  const out: NoteBlock[] = []
  for (const b of blocks) {
    const prev = out.at(-1)
    if (b.type === 'text' && prev?.type === 'text') {
      if (!stripHtml(b.html)) continue
      out[out.length - 1] = stripHtml(prev.html) ? { ...prev, html: `${prev.html}<br>${b.html}` } : b
      continue
    }
    if (b.type !== 'text' && prev?.type !== 'text') out.push(emptyText())
    out.push(b)
  }
  if (out.at(-1)?.type !== 'text') out.push(emptyText())
  return out
}

/**
 * Puts formulas, diagrams or text (one block or several) where the cursor is: text box `at.id` becomes `at.before`,
 * the blocks, then `at.after` (the box's HTML before and after the cursor, formatting kept). Without a cursor they go
 * at the end.
 */
export function insertNoteBlock(blocks: NoteBlock[], block: NoteBlock | NoteBlock[], at?: { id: string; before: string; after: string } | null): NoteBlock[] {
  const added = Array.isArray(block) ? block : [block]
  const k = at ? blocks.findIndex((b) => b.id === at.id && b.type === 'text') : -1
  const target = blocks[k]
  if (!at || !target || target.type !== 'text') return withTextAround([...blocks, ...added])
  return withTextAround([
    ...blocks.slice(0, k),
    { ...target, html: at.before },
    ...added,
    { id: makeBlockId(), type: 'text', html: at.after },
    ...blocks.slice(k + 1)
  ])
}

const MAX_AI_BLOCKS = 30

/**
 * Note blocks written by the AI ({ type: 'text', html } | { type: 'formula', latex, label } | { type: 'diagram', mermaid,
 * label }), made safe: allowed HTML only, LaTeX without $ signs, Mermaid without ``` fences. Anything else is dropped.
 */
export function noteBlocksFromAi(raw: unknown): NoteBlock[] {
  const out: NoteBlock[] = []
  for (const b of Array.isArray(raw) ? raw.slice(0, MAX_AI_BLOCKS) : []) {
    const r = (b ?? {}) as { type?: unknown; html?: unknown; latex?: unknown; mermaid?: unknown; code?: unknown; label?: unknown }
    const label = typeof r.label === 'string' ? r.label.trim().slice(0, 80) : ''
    if (r.type === 'text' && typeof r.html === 'string') {
      const html = sanitizeNoteHtml(r.html).trim()
      if (stripHtml(html)) out.push({ id: makeBlockId(), type: 'text', html })
    } else if (r.type === 'formula' && typeof r.latex === 'string') {
      const latex = r.latex.replace(/^\$+|\$+$/g, '').trim()
      if (latex) out.push({ id: makeBlockId(), type: 'formula', latex, label })
    } else if (r.type === 'diagram') {
      const source = typeof r.mermaid === 'string' ? r.mermaid : typeof r.code === 'string' ? r.code : ''
      const code = source.replace(/^```(?:mermaid)?\s*|\s*```$/gi, '').trim()
      if (code) out.push({ id: makeBlockId(), type: 'diagram', code, label })
    }
  }
  return out
}

/** The note of a task, as stored: the lasting note its topic shares with other tasks, or its own when there is none. */
export function noteOf(task: Pick<StudyItem, 'notes' | 'topicId'>, topics: readonly Topic[] | undefined): string {
  const shared = task.topicId != null ? topics?.find((t) => t.id === task.topicId)?.studyNote ?? '' : ''
  return shared.trim() ? shared : task.notes ?? ''
}

/**
 * A revision task has no topic, its note is its own: they all have the same name, so a shared note would mix up the exams
 * of a subject. Rows from before that are still linked; here they get the note they showed (detachRevisionsQuery saves it).
 */
export function withOwnRevisionNotes(items: StudyItem[], topics: readonly Topic[]): StudyItem[] {
  return items.map((i) => (i.kind === 'revision' && i.topicId != null ? { ...i, notes: noteOf(i, topics), topicId: null } : i))
}

/** Topics that no task uses any more but that still have a note. The note old revision tasks shared is not one: they have their own copy. */
export function topicsWithOnlyANote(items: readonly StudyItem[], topics: readonly Topic[] | undefined): Topic[] {
  const key = (subject: string, name: string) => `${subject}|${name}`.toLowerCase()
  const used = new Set(items.map((i) => i.topicId))
  const revisions = new Set(items.filter((i) => i.kind === 'revision').map((i) => key(i.subject, i.topicOrSection)))
  return (topics ?? []).filter((t) => !used.has(t.id) && notePreviewText(t.studyNote) && !revisions.has(key(t.subject, t.name)))
}

/** The note with plain text added at the end. Everything already in it, formulas and diagrams too, stays as it is. */
export function appendToNote(raw: string, text: string): string {
  const added = parseNoteBlocks(serializeNoteBlocks([{ id: makeBlockId(), type: 'text', html: escapeHtml(text.trim()).replace(/\r?\n/g, '<br>') }]))
  return serializeNoteBlocks(withTextAround([...parseNoteBlocks(raw), ...added]), noteSummary(raw))
}

/** The note with this AI summary in place of the old one. The student's own part stays as it is. */
export function withSummary(raw: string, summary: NoteSummary): string {
  return serializeNoteBlocks(parseNoteBlocks(raw), summary)
}

/** Whether the student's own part is over the limit. */
export function noteTooLong(raw: string): boolean {
  return serializeNoteBlocks(parseNoteBlocks(raw)).length > MAX_NOTE_CHARS
}

export interface RevisionSources {
  /** The exam's topics that have a note, in study order. */
  topics: { name: string; note: string }[]
  /** Topics of the exam without a note. */
  missing: string[]
  /** Changes when one of these notes changes. */
  from: string
}

function fingerprintOf(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return `${text.length.toString(36)}-${(h >>> 0).toString(36)}`
}

/** What the summary of a revision task is made from: the notes on the other topics of its exam. */
export function revisionSources(task: Pick<StudyItem, 'examId'>, s: Pick<ScheduleSnapshot, 'items' | 'topics'>): RevisionSources {
  const byName = new Map<string, { name: string; note: string }>()
  const siblings = s.items
    .filter((i) => task.examId != null && i.examId === task.examId && i.kind !== 'revision' && isStudyTopic(i))
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id)
  for (const i of siblings) {
    const key = i.topicOrSection.trim().toLowerCase()
    const note = noteOf(i, s.topics)
    if (!byName.get(key)?.note) byName.set(key, { name: i.topicOrSection, note: notePreviewText(note) ? note : '' })
  }
  const all = [...byName.values()]
  const topics = all.filter((t) => t.note)
  // Sorted, so moving a topic to another day does not count as a change.
  const from = fingerprintOf(topics.map((t) => `${t.name}\n${t.note}`).sort().join('\n\n'))
  return { topics, missing: all.filter((t) => !t.note).map((t) => t.name), from }
}

/** The whole note as readable text, for the AI: line breaks and lists kept, formulas as LaTeX, diagrams as Mermaid. */
export function noteToText(raw: string | null | undefined): string {
  const summary = noteSummary(raw)
  return [blocksToText(parseNoteBlocks(raw)), summary ? `[summary the app made of the topic notes]\n${blocksToText(summary.blocks)}` : ''].filter(Boolean).join('\n')
}

function blocksToText(blocks: NoteBlock[]): string {
  return blocks.map((b) => {
    if (b.type === 'formula') return `[formula${b.label ? ` "${b.label}"` : ''}] ${b.latex}`
    if (b.type === 'diagram') return `[diagram${b.label ? ` "${b.label}"` : ''}]\n${b.code}`
    return b.html
      .replace(/<li>/gi, '- ')
      .replace(/<br\s*\/?>|<\/(p|div|li|h2|h3)>/gi, '\n')
      .split('\n').map(stripHtml).filter(Boolean).join('\n')
  }).filter((t) => t.trim()).join('\n')
}

/** `summary` is only for a revision note: pass the one it has, or it is gone. */
export function serializeNoteBlocks(blocks: NoteBlock[], summary?: NoteSummary | null): string {
  const cleaned: NoteBlock[] = []
  for (const b of blocks) {
    if (b.type === 'text') {
      const html = sanitizeNoteHtml(b.html)
      if (stripHtml(html).length > 0) cleaned.push({ id: b.id, type: 'text', html })
    } else if (b.type === 'formula' && b.latex.trim()) {
      cleaned.push({ id: b.id, type: 'formula', latex: b.latex.trim(), ...(b.label?.trim() ? { label: b.label.trim() } : {}) })
    } else if (b.type === 'diagram' && b.code.trim()) {
      cleaned.push({ id: b.id, type: 'diagram', code: b.code.trim(), ...(b.label?.trim() ? { label: b.label.trim() } : {}) })
    }
  }
  if (cleaned.length === 0 && !summary) return ''
  const payload: StoredNotes = { v: 1, blocks: cleaned, ...(summary ? { summary } : {}) }
  return JSON.stringify(payload)
}

/** Human-readable 1-line summary for cards/lists (never shows raw JSON or HTML). */
export function notePreviewText(raw: string | null | undefined): string {
  const text = (raw ?? '').trim()
  if (!text) return ''
  const own = parseNoteBlocks(text)
  const parts: string[] = []
  for (const b of serializeNoteBlocks(own) ? own : noteSummary(text)?.blocks ?? own) {
    if (b.type === 'text') {
      const s = stripHtml(b.html)
      if (s) parts.push(s)
    } else if (b.type === 'formula') {
      parts.push(b.label?.trim() ? `∑ ${b.label.trim()}` : '∑ Formula')
    } else if (b.type === 'diagram') {
      parts.push(b.label?.trim() ? `◇ ${b.label.trim()}` : '◇ Diagram')
    }
  }
  return parts.join(' · ')
}
