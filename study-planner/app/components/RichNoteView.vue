<script setup lang="ts">
import 'katex/dist/katex.min.css'
import katex from 'katex'
import { Marked } from 'marked'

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
    if (!it) return ''
    if (it.topicId != null) {
      const tp = s.topics?.find((x) => x.id === it.topicId)
      if (tp?.studyNote) return tp.studyNote
    }
    return it.notes ?? ''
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
    return `<code>${escapeHtml(expr)}</code>`
  }
}

const marked = new Marked({ gfm: true, breaks: true })

function buildHtml(source: string): { html: string; diagrams: string[] } {
  if (!source.trim()) return { html: '', diagrams: [] }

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
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches
  mermaid.initialize({ startOnLoad: false, theme: dark ? 'dark' : 'default', securityLevel: 'strict' })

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
  <div ref="container" class="prose-note" v-html="renderedHtml" />
</template>
