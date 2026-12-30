<script setup lang="ts">
import 'katex/dist/katex.min.css'
import katex from 'katex'
import { Marked } from 'marked'
import { noteOf, noteSummary, parseNoteBlocks, sanitizeNoteHtml } from '#shared/utils/notes'

const props = defineProps<{ topicId?: number; taskId?: number; content?: string }>()
const { snapshot } = usePlanner()

const resolvedContent = computed(() => {
  if (props.content !== undefined) return props.content
  const s = snapshot.value
  if (!s) return ''
  if (props.topicId != null) {
    const tp = s.topics?.find((x) => x.id === props.topicId)
    if (tp?.studyNote) return tp.studyNote
    const linked = s.items.find((i) => i.topicId === props.topicId && i.notes.trim())
    return linked?.notes ?? ''
  }
  if (props.taskId != null) {
    const it = s.items.find((i) => i.id === props.taskId)
    return it ? noteOf(it, s.topics) : ''
  }
  return ''
})

const container = ref<HTMLElement | null>(null)
const renderedHtml = ref('')

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function renderLatex(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr.trim(), { displayMode, throwOnError: false })
  } catch {
    reportClientError('render', 'formula could not be drawn')
    return `<code>${escapeHtml(expr)}</code>`
  }
}

const marked = new Marked({ gfm: true, breaks: true })

function buildHtml(source: string): { html: string; diagrams: string[] } {
  const trimmed = source.trim()
  if (!trimmed) return { html: '', diagrams: [] }

  // Structured visual notebook blocks ({ v: 1, blocks: [...] }) from TaskBookCard.
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { v?: unknown; blocks?: unknown }
      if (parsed.v === 1 && Array.isArray(parsed.blocks)) {
        const diagrams: string[] = []
        const parts: string[] = []
        for (const b of [...parseNoteBlocks(trimmed), ...(noteSummary(trimmed)?.blocks ?? [])]) {
          if (b.type === 'text') {
            const safe = sanitizeNoteHtml(b.html)
            if (safe.trim()) parts.push(`<div class="my-2">${safe}</div>`)
          } else if (b.type === 'formula' && b.latex.trim()) {
            const heading = b.label?.trim() ? `<p class="mb-1 text-xs font-bold text-indigo-700 dark:text-indigo-300">∑ ${escapeHtml(b.label.trim())}</p>` : ''
            parts.push(`<div class="my-3 rounded-2xl border border-indigo-200 bg-indigo-50/50 p-3 text-center dark:border-indigo-800 dark:bg-indigo-950/30">${heading}<div class="overflow-x-auto">${renderLatex(b.latex, true)}</div></div>`)
          } else if (b.type === 'diagram' && b.code.trim()) {
            const idx = diagrams.push(b.code.trim()) - 1
            const heading = b.label?.trim() ? `<p class="mb-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">◇ ${escapeHtml(b.label.trim())}</p>` : ''
            parts.push(`<div class="my-3 rounded-2xl border border-emerald-200 bg-emerald-50/40 p-3 dark:border-emerald-800 dark:bg-emerald-950/25">${heading}<div class="mermaid-slot overflow-x-auto rounded-xl bg-white/80 p-2 dark:bg-slate-900/60" data-mermaid-idx="${idx}"></div></div>`)
          }
        }
        return { html: parts.join(''), diagrams }
      }
    } catch {
      // Not valid structured JSON; fall through to markdown.
    }
  }

  const diagrams: string[] = []
  const mathBlocks: string[] = []

  // 1. Extract fenced mermaid blocks before escaping/markdown.
  let text = source.replace(/```mermaid\s*\r?\n([\s\S]*?)```/gi, (_, code: string) => {
    const idx = diagrams.push(code.trim()) - 1
    return `\n\n@@MERMAID_${idx}@@\n\n`
  })

  // 2. Extract block LaTeX $$...$$ and inline LaTeX $...$.
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => {
    const idx = mathBlocks.push(`<div class="my-3 overflow-x-auto text-center">${renderLatex(expr, true)}</div>`) - 1
    return `\n\n@@MATH_${idx}@@\n\n`
  })
  text = text.replace(/(?<!\$)\$(?!\$)([^$\n]+?)(?<!\$)\$(?!\$)/g, (_, expr: string) => {
    const idx = mathBlocks.push(renderLatex(expr, false)) - 1
    return `@@MATH_${idx}@@`
  })

  // 3. Escape raw HTML in user markdown for XSS safety, then parse markdown.
  const safeMarkdown = escapeHtml(text)
  let html = marked.parse(safeMarkdown) as string

  // 4. Re-insert rendered KaTeX and Mermaid placeholders.
  html = html.replace(/@@MATH_(\d+)@@/g, (_, i: string) => mathBlocks[Number(i)] ?? '')
  html = html.replace(/<p>@@MERMAID_(\d+)@@<\/p>|@@MERMAID_(\d+)@@/g, (_, a?: string, b?: string) => {
    const idx = Number(a ?? b)
    return `<div class="mermaid-slot my-3 overflow-x-auto rounded-2xl bg-slate-50 p-3 dark:bg-slate-900/60" data-mermaid-idx="${idx}"></div>`
  })

  return { html, diagrams }
}

async function renderDiagrams(diagrams: string[]) {
  if (!import.meta.client || diagrams.length === 0 || !container.value) return
  await nextTick()
  const mermaid = (await import('mermaid')).default
  mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'strict' })

  const slots = container.value.querySelectorAll<HTMLElement>('.mermaid-slot')
  for (const el of slots) {
    const idx = Number(el.dataset.mermaidIdx)
    const code = diagrams[idx]
    if (!code) continue
    try {
      const id = `mmd-${idx}-${Math.random().toString(36).slice(2, 8)}`
      const { svg } = await mermaid.render(id, code)
      el.innerHTML = svg
    } catch {
      // Fixed text: the library's own message quotes the student's note.
      reportClientError('render', 'diagram could not be drawn')
      el.innerHTML = `<pre class="text-xs text-rose-600 dark:text-rose-300">Diagram syntax error:\n${escapeHtml(code)}</pre>`
    }
  }
}

watch(
  resolvedContent,
  (val) => {
    const { html, diagrams } = buildHtml(val ?? '')
    renderedHtml.value = html
    renderDiagrams(diagrams)
  },
  { immediate: true }
)
</script>

<template>
  <div ref="container" v-bind="uiWidget('RichNoteView', { taskId, topicId })" class="prose-note" v-html="renderedHtml" />
</template>
