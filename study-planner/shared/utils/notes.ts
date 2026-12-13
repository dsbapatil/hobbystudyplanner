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

export function makeBlockId(): string {
  return `b_${Math.random().toString(36).slice(2, 9)}`
}

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Strips unsafe tags and all attributes from rich-text HTML. */
export function sanitizeNoteHtml(html: string): string {
  if (!html) return ''
  // Remove script/style blocks entirely.
  const withoutScripts = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  return withoutScripts.replace(/<\/?([a-z0-9]+)(?:\s[^>]*)?>/gi, (match, tag: string) => {
    const lower = tag.toLowerCase()
    if (!ALLOWED_TAGS.has(lower)) return ''
    return match.startsWith('</') ? `</${lower}>` : lower === 'br' ? '<br>' : `<${lower}>`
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
