// Structured visual notebook blocks stored inside study_items.notes (JSON).
// Backward-compatible with legacy plain-text notes.

export type NoteBlock =
  | { id: string; type: 'text'; html: string }
  | { id: string; type: 'formula'; latex: string; label?: string }
  | { id: string; type: 'diagram'; code: string; label?: string }

interface StoredNotes {
  v: 1
  blocks: NoteBlock[]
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

export function parseNoteBlocks(raw: string | null | undefined): NoteBlock[] {
  const text = (raw ?? '').trim()
  if (!text) return [{ id: makeBlockId(), type: 'text', html: '' }]

  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Partial<StoredNotes>
      if (parsed.v === 1 && Array.isArray(parsed.blocks) && parsed.blocks.length > 0) {
        return parsed.blocks.map((b) => {
          const id = typeof b.id === 'string' && b.id ? b.id : makeBlockId()
          if (b.type === 'formula') return { id, type: 'formula', latex: String(b.latex ?? ''), label: b.label ? String(b.label) : '' }
          if (b.type === 'diagram') return { id, type: 'diagram', code: String(b.code ?? ''), label: b.label ? String(b.label) : '' }
          return { id, type: 'text', html: sanitizeNoteHtml(String((b as { html?: string }).html ?? '')) }
        })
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

export function serializeNoteBlocks(blocks: NoteBlock[]): string {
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
  if (cleaned.length === 0) return ''
  const payload: StoredNotes = { v: 1, blocks: cleaned }
  return JSON.stringify(payload)
}

/** Human-readable 1-line summary for cards/lists (never shows raw JSON or HTML). */
export function notePreviewText(raw: string | null | undefined): string {
  const text = (raw ?? '').trim()
  if (!text) return ''
  const blocks = parseNoteBlocks(text)
  const parts: string[] = []
  for (const b of blocks) {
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
