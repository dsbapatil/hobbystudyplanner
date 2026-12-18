import type { ScheduleSnapshot } from '../types/planner'
import {
  COMPONENT_NAMES,
  COMPONENT_SCHEMAS,
  LAYOUT_COUNTS,
  LAYOUT_KINDS,
  type ComponentName,
  type ComponentSpec,
  type LayoutKind,
  type Screen,
  type ScreenBanner
} from '../ui/components'

const HTML_TAG_RE = /<\/?[a-z][^>]*>/i

export type ScreenValidation =
  | { ok: true; screen: Screen }
  | { ok: false; error: 'bad_screen'; reason: string }

const bad = (reason: string): ScreenValidation => ({ ok: false, error: 'bad_screen', reason })

/**
 * Strictly validates a Screen against the closed component list, layout counts, unique components,
 * zod prop schemas, and existing IDs in `snapshot` (05-layouts.md section 3).
 * Never silently fixes a broken screen: rejects the whole screen with a clear reason.
 */
export function validateScreen(
  raw: { layout?: unknown; components?: unknown; banner?: unknown; source?: Screen['source'] },
  snapshot: ScheduleSnapshot,
  opts: { requireAgendaOptions?: boolean } = {}
): ScreenValidation {
  if (typeof raw.layout !== 'string' || !(LAYOUT_KINDS as readonly string[]).includes(raw.layout)) {
    return bad(`Invalid layout "${String(raw.layout)}". Use one of: ${LAYOUT_KINDS.join(', ')}.`)
  }
  const layout = raw.layout as LayoutKind
  const list: unknown[] = Array.isArray(raw.components) ? raw.components : []
  const expected = LAYOUT_COUNTS[layout]
  if (list.length !== expected) return bad(`Layout "${layout}" requires exactly ${expected} component(s), got ${list.length}.`)

  let banner: ScreenBanner | undefined
  if (raw.banner != null) {
    if (typeof raw.banner !== 'object') return bad('banner must be an object')
    const b = raw.banner as { text?: unknown; key?: unknown; params?: unknown; tone?: unknown }
    const tone = b.tone === 'info' || b.tone === 'warm' || b.tone === 'warning' ? b.tone : undefined
    if (typeof b.text === 'string') {
      const text = b.text.trim()
      if (!text) return bad('banner.text must not be empty')
      if (HTML_TAG_RE.test(text)) return bad('banner.text must be plain text without HTML')
      banner = { text: text.slice(0, 240), ...(tone ? { tone } : {}) }
    } else if (typeof b.key === 'string' && b.key.trim()) {
      banner = { key: b.key.trim(), ...(b.params && typeof b.params === 'object' ? { params: b.params as Record<string, string | number> } : {}), ...(tone ? { tone } : {}) }
    } else {
      return bad('banner requires text or key')
    }
  }

  const seen = new Set<string>()
  const validated: ComponentSpec[] = []
  for (let i = 0; i < list.length; i++) {
    const entry = list[i]
    if (!entry || typeof entry !== 'object') return bad(`components[${i}] must be an object with name and props`)
    const { name, props } = entry as { name?: unknown; props?: unknown }
    if (typeof name !== 'string' || !(COMPONENT_NAMES as readonly string[]).includes(name)) {
      return bad(`Unknown component "${String(name)}". Allowed: ${COMPONENT_NAMES.join(', ')}.`)
    }
    if (seen.has(name)) return bad(`Duplicate component "${name}" in the same screen.`)
    seen.add(name)

    const parsed = COMPONENT_SCHEMAS[name as ComponentName].safeParse(props ?? {})
    if (!parsed.success) return bad(`Invalid props for ${name}: ${parsed.error.issues[0]?.message ?? 'validation failed'}`)

    // Verify referenced IDs belong to this student's snapshot.
    const p = parsed.data as { examId?: unknown; taskId?: unknown; topicId?: unknown }
    if (typeof p.examId === 'number' && !snapshot.exams.some((e) => e.id === p.examId)) return bad(`Unknown examId ${p.examId} in ${name}.`)
    if (typeof p.taskId === 'number' && !snapshot.items.some((it) => it.id === p.taskId)) return bad(`Unknown taskId ${p.taskId} in ${name}.`)
    if (typeof p.topicId === 'number' && snapshot.topics && !snapshot.topics.some((tp) => tp.id === p.topicId)) return bad(`Unknown topicId ${p.topicId} in ${name}.`)
    validated.push({ name, props: parsed.data } as ComponentSpec)
  }

  if (opts.requireAgendaOptions && !seen.has('AgendaOptions')) return bad('A proposal is open: the screen must include AgendaOptions.')

  return { ok: true, screen: { layout, components: validated, ...(banner ? { banner } : {}), source: raw.source ?? 'agent' } }
}
