<script setup lang="ts">
import { makeBlockId, parseNoteBlocks, serializeNoteBlocks, type NoteBlock } from '#shared/utils/notes'
import { colorForSubject } from '#shared/utils/palette'

const { t, locale } = useI18n()
const api = useApi()
const { snapshot, activeTaskId, activeBookScope, closeTaskBook, openTaskBook, toggleDone, updateItem, updateItemNotes, removeItem, notify } = usePlanner()
const { formatDate } = useUiText()

const item = computed(() => snapshot.value?.items.find((i) => i.id === activeTaskId.value) ?? null)
const exam = computed(() => (item.value?.examId ? snapshot.value?.exams.find((e) => e.id === item.value!.examId) ?? null : null))
const color = computed(() => exam.value?.color ?? (item.value ? colorForSubject(item.value.subject) : '#6366f1'))

const contextTasks = computed(() => {
  if (!item.value || !snapshot.value) return []
  const current = item.value
  const all = snapshot.value.items
  if (activeBookScope.value === 'day') {
    return all
      .filter((i) => i.scheduledDate === current.scheduledDate && i.status !== 'spillover')
      .sort((a, b) => a.category.localeCompare(b.category) || a.id - b.id)
  }
  if (activeBookScope.value === 'exam' && current.examId != null) {
    return all
      .filter((i) => i.examId === current.examId)
      .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id)
  }
  return all
    .filter((i) => i.subject.toLowerCase() === current.subject.toLowerCase())
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id)
})

const contextHeading = computed(() => {
  if (!item.value) return ''
  const count = contextTasks.value.length
  if (activeBookScope.value === 'day') return t('ui.book.dayTasks', { date: formatDate(item.value.scheduledDate), count })
  if (activeBookScope.value === 'exam' && exam.value) return t('ui.book.examTasks', { exam: exam.value.title, count })
  return t('ui.book.subjectTasks', { subject: item.value.subject, count })
})

// ----- Inline Title Rename & Delete -----
const editingTitle = ref(false)
const editingMeta = ref(false)
const titleDraft = ref('')
const titleSaving = ref(false)

function startEditTitle() {
  if (!item.value) return
  titleDraft.value = item.value.topicOrSection
  editingTitle.value = true
}

function cancelEditTitle() {
  editingTitle.value = false
  titleDraft.value = ''
}

async function saveTitle() {
  if (!item.value || titleSaving.value) return
  const next = titleDraft.value.trim()
  if (!next) return
  if (next === item.value.topicOrSection) {
    cancelEditTitle()
    return
  }
  titleSaving.value = true
  const ok = await updateItem(item.value, { topicOrSection: next })
  titleSaving.value = false
  if (ok) cancelEditTitle()
}

async function deleteCurrentItem() {
  if (!item.value) return
  if (!window.confirm(t('ui.confirmDeleteItem', { topic: item.value.topicOrSection }))) return
  const target = item.value
  const ok = await removeItem(target)
  if (ok) closeTaskBook()
}

// ----- Visual Notebook Blocks -----
const blocks = ref<NoteBlock[]>([])
const savedSerialized = ref('')
const saving = ref(false)
const activePanel = ref<'none' | 'formula' | 'diagram'>('none')
const aiPrompt = ref('')
const aiBusy = ref(false)
const textRefs = new Map<string, HTMLElement>()

function setTextRef(id: string, el: unknown) {
  if (el instanceof HTMLElement) {
    textRefs.set(id, el)
    const block = blocks.value.find((b) => b.id === id)
    if (block?.type === 'text' && el.innerHTML !== block.html) el.innerHTML = block.html
  } else {
    textRefs.delete(id)
  }
}

watch(
  item,
  (current) => {
    if (!current) return
    editingTitle.value = false
    editingMeta.value = false
    blocks.value = parseNoteBlocks(current.notes)
    savedSerialized.value = serializeNoteBlocks(blocks.value)
    activePanel.value = 'none'
    aiPrompt.value = ''
    nextTick(() => {
      for (const b of blocks.value) {
        if (b.type === 'text') {
          const el = textRefs.get(b.id)
          if (el) el.innerHTML = b.html
        }
      }
    })
  },
  { immediate: true }
)

const isDirty = computed(() => !!item.value && serializeNoteBlocks(blocks.value) !== savedSerialized.value)

function onTextInput(blockId: string, e: Event) {
  const html = (e.target as HTMLElement).innerHTML
  const b = blocks.value.find((x) => x.id === blockId)
  if (b?.type === 'text') b.html = html
}

function ensureTextBlockAtEnd() {
  if (blocks.value.at(-1)?.type !== 'text') {
    blocks.value.push({ id: makeBlockId(), type: 'text', html: '' })
  }
}

function formatText(command: string, value?: string) {
  document.execCommand(command, false, value)
}

function highlightSelection() {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed) return
  document.execCommand('hiliteColor', false, '#fef08a')
}

function removeBlock(idx: number) {
  blocks.value.splice(idx, 1)
  if (blocks.value.length === 0) blocks.value.push({ id: makeBlockId(), type: 'text', html: '' })
}

// ----- Quick Presets (no syntax needed) -----
const QUICK_FORMULAS = [
  { label: 'Pythagoras', latex: 'a^2 + b^2 = c^2' },
  { label: 'Quadratic', latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}' },
  { label: 'Circle area', latex: 'A = \\pi r^2' },
  { label: 'Speed', latex: 'v = \\frac{s}{t}' },
  { label: 'Slope', latex: 'm = \\frac{y_2 - y_1}{x_2 - x_1}' }
]

const QUICK_DIAGRAMS = [
  { label: 'Steps', code: 'graph LR\n  A["Step 1"] --> B["Step 2"] --> C["Result"]' },
  { label: 'Cycle', code: 'graph TD\n  A["Start"] --> B["Next"]\n  B --> C["Finish"]\n  C --> A' },
  { label: 'Mind map', code: 'graph TD\n  Main["Main Topic"] --> B["Idea 1"]\n  Main --> C["Idea 2"]\n  Main --> D["Idea 3"]' }
]

function insertFormula(label: string, latex: string) {
  blocks.value.push({ id: makeBlockId(), type: 'formula', label, latex })
  ensureTextBlockAtEnd()
  activePanel.value = 'none'
  aiPrompt.value = ''
}

function insertDiagram(label: string, code: string) {
  blocks.value.push({ id: makeBlockId(), type: 'diagram', label, code })
  ensureTextBlockAtEnd()
  activePanel.value = 'none'
  aiPrompt.value = ''
}

// ----- AI Helpers (Formula, Diagram, Study Summary) -----
async function generateWithAi(mode: 'formula' | 'diagram' | 'summary') {
  if (!item.value || aiBusy.value) return
  const prompt =
    mode === 'summary'
      ? `Write clear study notes for ${item.value.subject}: ${item.value.topicOrSection}`
      : aiPrompt.value.trim()
  if (!prompt) return
  aiBusy.value = true
  try {
    const res = await api.noteHelper({
      mode,
      prompt,
      subject: item.value.subject,
      topic: item.value.topicOrSection,
      locale: locale.value as 'en' | 'nl'
    })
    if (mode === 'formula' && res.latex) insertFormula(res.label, res.latex)
    else if (mode === 'diagram' && res.mermaid) insertDiagram(res.label, res.mermaid)
    else if (mode === 'summary' && res.html) {
      const id = makeBlockId()
      blocks.value.push({ id, type: 'text', html: res.html })
      nextTick(() => {
        const el = textRefs.get(id)
        if (el) el.innerHTML = res.html!
      })
    } else {
      notify(t('ui.assistant.failed'))
    }
  } catch {
    notify(t('ui.assistant.failed'))
  } finally {
    aiBusy.value = false
  }
}

async function save() {
  if (!item.value || saving.value) return
  saving.value = true
  const serialized = serializeNoteBlocks(blocks.value)
  const ok = await updateItemNotes(item.value, serialized)
  saving.value = false
  if (ok) savedSerialized.value = serialized
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && item.value) closeTaskBook()
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Transition name="modal">
    <div
      v-if="item"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-6"
      @click.self="closeTaskBook"
    >
      <div
        class="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl bg-white text-slate-900 shadow-2xl ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:ring-slate-700"
        role="dialog"
        aria-modal="true"
      >
        <!-- Book Top Spine -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
          <div class="flex min-w-0 flex-1 items-center gap-2.5">
            <span class="size-3.5 shrink-0 rounded-full" :style="{ backgroundColor: color }" />
            <span class="shrink-0 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">{{ item.subject }}</span>
            <span class="text-slate-300 dark:text-slate-600">/</span>
            <form v-if="editingTitle" class="flex min-w-0 flex-1 items-center gap-1.5" @submit.prevent="saveTitle" @keydown.esc.stop="cancelEditTitle">
              <input v-model="titleDraft" class="input !min-h-9 min-w-0 flex-1 text-sm" :aria-label="t('ui.draft.topic')" />
              <button class="btn btn-primary !min-h-9 !px-3 text-xs" type="submit" :disabled="titleSaving || !titleDraft.trim()">{{ t('ui.save') }}</button>
              <button class="btn btn-soft !min-h-9 !px-2.5 text-xs" type="button" @click="cancelEditTitle">✕</button>
            </form>
            <template v-else>
              <h2 class="truncate text-base font-bold sm:text-lg">{{ item.topicOrSection }}</h2>
              <button
                class="btn btn-soft !min-h-8 shrink-0 !px-2.5 text-xs"
                type="button"
                :aria-label="t('ui.edit')"
                :title="t('ui.edit')"
                @click="startEditTitle"
              >
                ✎
              </button>
            </template>
          </div>
          <div class="flex items-center gap-2">
            <button
              class="btn btn-primary !min-h-9 !px-4 text-xs"
              type="button"
              :disabled="saving || !isDirty"
              @click="save"
            >
              {{ saving ? '…' : t('ui.save') }}
            </button>
            <button class="btn btn-soft !min-h-9 !px-3 text-xs" type="button" :aria-label="t('ui.close')" @click="closeTaskBook">✕</button>
          </div>
        </div>

        <!-- Open Book: Left Page (Context Tasks) | Right Page (Visual Kid-Friendly Notebook) -->
        <div class="grid min-h-0 flex-1 grid-cols-1 divide-y divide-slate-200 dark:divide-slate-700 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          <!-- Left Page -->
          <aside class="flex flex-col gap-3 overflow-y-auto bg-slate-50/70 p-4 dark:bg-slate-900/40 lg:col-span-4">
            <div class="space-y-2 rounded-2xl bg-white p-3 ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700">
              <div class="flex items-center justify-between gap-2">
                <span class="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-semibold text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200">
                  {{ t(`ui.category.${item.category}`) }}
                </span>
                <span class="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  {{ formatDate(item.scheduledDate) }}
                  <button
                    class="rounded-full px-1.5 py-0.5 text-xs font-semibold text-indigo-600 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-950/50"
                    type="button"
                    @click="editingMeta = !editingMeta"
                  >
                    {{ editingMeta ? t('ui.cancel') : t('ui.item.editDetails') }}
                  </button>
                </span>
              </div>
              <ItemMetaEditor v-if="editingMeta" :item="item" @saved="editingMeta = false" @cancel="editingMeta = false" />
              <p v-if="exam" class="text-xs font-medium text-rose-600 dark:text-rose-300">
                🎯 {{ exam.title }} ({{ formatDate(exam.examDate) }})
              </p>
              <div class="flex gap-2">
                <button
                  class="btn flex-1 !min-h-10 text-xs"
                  :class="item.status === 'done' ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'btn-soft'"
                  type="button"
                  @click="toggleDone(item)"
                >
                  {{ item.status === 'done' ? `✓ ${t('ui.book.done')}` : t('ui.checklist.tick') }}
                </button>
                <button
                  class="btn btn-danger !min-h-10 !px-3 text-xs"
                  type="button"
                  :aria-label="t('ui.remove')"
                  :title="t('ui.remove')"
                  @click="deleteCurrentItem"
                >
                  {{ t('ui.remove') }}
                </button>
              </div>
            </div>

            <div class="space-y-1.5">
              <h3 class="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {{ contextHeading }}
              </h3>
              <ul class="space-y-1.5">
                <li v-for="task in contextTasks" :key="task.id">
                  <button
                    class="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition"
                    :class="
                      task.id === item.id
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'bg-white text-slate-800 hover:bg-slate-100 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                    "
                    type="button"
                    @click="openTaskBook(task.id)"
                  >
                    <span class="text-xs">{{ task.status === 'done' ? '✓' : '○' }}</span>
                    <div class="min-w-0 flex-1">
                      <p class="truncate font-medium">{{ task.topicOrSection }}</p>
                      <p class="text-[11px] opacity-75">
                        {{ activeBookScope === 'day' ? task.subject : formatDate(task.scheduledDate) }} · {{ t(`ui.category.${task.category}`) }}
                      </p>
                    </div>
                    <span v-if="task.notes?.trim()" class="text-xs" title="Has notes">📝</span>
                  </button>
                </li>
              </ul>
            </div>
          </aside>

          <!-- Right Page: Visual WYSIWYG Notebook -->
          <section class="flex min-h-0 flex-col p-4 lg:col-span-8">
            <!-- Kid-friendly Toolbar (no markdown syntax!) -->
            <div class="mb-3 flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-2.5 dark:border-slate-700">
              <button class="tool-btn font-bold" type="button" title="Bold" @mousedown.prevent="formatText('bold')">B</button>
              <button class="tool-btn italic" type="button" title="Italic" @mousedown.prevent="formatText('italic')">I</button>
              <button class="tool-btn underline" type="button" title="Underline" @mousedown.prevent="formatText('underline')">U</button>
              <button class="tool-btn" type="button" title="Highlight" @mousedown.prevent="highlightSelection">🖍</button>
              <button class="tool-btn" type="button" title="Heading" @mousedown.prevent="formatText('formatBlock', 'H3')">H</button>
              <button class="tool-btn" type="button" title="Bullet list" @mousedown.prevent="formatText('insertUnorderedList')">• List</button>
              <button class="tool-btn" type="button" title="Numbered list" @mousedown.prevent="formatText('insertOrderedList')">1. List</button>

              <span class="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-700" />

              <button
                class="tool-btn"
                :class="activePanel === 'formula' ? '!bg-indigo-600 !text-white' : ''"
                type="button"
                @click="activePanel = activePanel === 'formula' ? 'none' : 'formula'"
              >
                ∑ {{ t('ui.book.addFormula') }}
              </button>
              <button
                class="tool-btn"
                :class="activePanel === 'diagram' ? '!bg-emerald-600 !text-white' : ''"
                type="button"
                @click="activePanel = activePanel === 'diagram' ? 'none' : 'diagram'"
              >
                ◇ {{ t('ui.book.addDiagram') }}
              </button>
              <button
                class="tool-btn !bg-amber-100 !text-amber-900 hover:!bg-amber-200 dark:!bg-amber-900/40 dark:!text-amber-100"
                type="button"
                :disabled="aiBusy"
                @click="generateWithAi('summary')"
              >
                ✨ {{ aiBusy ? '…' : t('ui.book.aiSummary') }}
              </button>
            </div>

            <!-- Formula AI & Quick-Pick Drawer -->
            <div v-if="activePanel === 'formula'" class="mb-3 space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50/60 p-3 dark:border-indigo-800 dark:bg-indigo-950/40">
              <p class="text-xs font-bold">{{ t('ui.book.formulaPromptLabel') }}</p>
              <form class="flex gap-2" @submit.prevent="generateWithAi('formula')">
                <input
                  v-model="aiPrompt"
                  class="input !min-h-10 text-sm"
                  :placeholder="t('ui.book.formulaPlaceholder')"
                  :disabled="aiBusy"
                />
                <button class="btn btn-primary !min-h-10 shrink-0 text-xs" type="submit" :disabled="aiBusy || !aiPrompt.trim()">
                  ✨ {{ aiBusy ? '…' : t('ui.book.aiWrite') }}
                </button>
              </form>
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">{{ t('ui.book.quickPick') }}</span>
                <button
                  v-for="f in QUICK_FORMULAS"
                  :key="f.label"
                  class="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-100 dark:bg-slate-800 dark:text-indigo-200 dark:ring-indigo-700"
                  type="button"
                  @click="insertFormula(f.label, f.latex)"
                >
                  {{ f.label }}
                </button>
              </div>
            </div>

            <!-- Diagram AI & Quick-Pick Drawer -->
            <div v-if="activePanel === 'diagram'" class="mb-3 space-y-2 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-800 dark:bg-emerald-950/40">
              <p class="text-xs font-bold">{{ t('ui.book.diagramPromptLabel') }}</p>
              <form class="flex gap-2" @submit.prevent="generateWithAi('diagram')">
                <input
                  v-model="aiPrompt"
                  class="input !min-h-10 text-sm"
                  :placeholder="t('ui.book.diagramPlaceholder')"
                  :disabled="aiBusy"
                />
                <button class="btn btn-primary !min-h-10 shrink-0 text-xs" type="submit" :disabled="aiBusy || !aiPrompt.trim()">
                  ✨ {{ aiBusy ? '…' : t('ui.book.aiDraw') }}
                </button>
              </form>
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">{{ t('ui.book.quickPick') }}</span>
                <button
                  v-for="d in QUICK_DIAGRAMS"
                  :key="d.label"
                  class="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100 dark:bg-slate-800 dark:text-emerald-200 dark:ring-emerald-700"
                  type="button"
                  @click="insertDiagram(d.label, d.code)"
                >
                  {{ d.label }}
                </button>
              </div>
            </div>

            <!-- Notebook Page Canvas -->
            <div class="min-h-0 flex-1 space-y-3 overflow-y-auto rounded-2xl border border-slate-200 bg-amber-50/30 p-4 dark:border-slate-700 dark:bg-slate-900/50">
              <template v-for="(block, idx) in blocks" :key="block.id">
                <div
                  v-if="block.type === 'text'"
                  :ref="(el) => setTextRef(block.id, el)"
                  contenteditable="true"
                  class="prose-note min-h-24 rounded-xl p-2 outline-none focus:bg-white/70 focus:ring-2 focus:ring-indigo-300 dark:focus:bg-slate-800/70"
                  :data-placeholder="idx === 0 ? t('ui.book.canvasPlaceholder') : ''"
                  @input="onTextInput(block.id, $event)"
                />
                <NoteFormulaBlock
                  v-else-if="block.type === 'formula'"
                  :latex="block.latex"
                  :label="block.label"
                  @update="block.latex = $event"
                  @remove="removeBlock(idx)"
                />
                <NoteDiagramBlock
                  v-else-if="block.type === 'diagram'"
                  :code="block.code"
                  :label="block.label"
                  @update="block.code = $event"
                  @remove="removeBlock(idx)"
                />
              </template>
            </div>
          </section>
        </div>
      </div>
    </div>
  </Transition>
</template>
