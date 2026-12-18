<script setup lang="ts">
import type { StudyItem, Topic } from '#shared/types/planner'
import { addDays } from '#shared/utils/dates'
import { makeBlockId, notePreviewText, parseNoteBlocks, serializeNoteBlocks, stripHtml, type NoteBlock } from '#shared/utils/notes'
import { visibleItemsOn } from '#shared/utils/rules'
import { isStudyTopic } from '#shared/utils/workload'
import { ApiError } from '~/composables/useApi'

// TaskBookCard (04-components.md, 07-pages.md): the notebook.
// - Book: with a `scope` (or an `examId` / `subject` alone) it is an open book — the topics of that
//   day / exam / subject on the left page, the note of the picked topic on the right page.
//   The subject book shows one entry per topic: one topic, one note.
// - Single note: with only `taskId` or `topicId` it shows just that note.
const props = defineProps<{
  taskId?: number
  topicId?: number
  subject?: string
  examId?: number
  scope?: 'day' | 'exam' | 'subject'
}>()

const { t, locale } = useI18n()
const api = useApi()
const { snapshot, today, toggleDone, updateItem, updateItemNotes, removeItem, updateTopic, closeModal } = usePlanner()
const { formatDate, errorText } = useUiText()

type Scope = 'day' | 'exam' | 'subject'
interface BookEntry {
  key: string
  task: StudyItem | null
  topic: Topic | null
  title: string
  sub: string
}

const topicsById = computed(() => new Map((snapshot.value?.topics ?? []).map((tp) => [tp.id, tp])))

/** The task the book was opened on; it fixes the day / exam / subject, so the list stays put while browsing. */
const anchorTask = computed<StudyItem | null>(() => {
  const items = snapshot.value?.items ?? []
  if (props.taskId != null) return items.find((i) => i.id === props.taskId) ?? null
  if (props.topicId != null) return items.find((i) => i.topicId === props.topicId) ?? null
  return null
})

const scope = computed<Scope | null>(() => {
  if (props.scope) return props.scope
  if (props.examId != null) return 'exam'
  if (props.subject && props.taskId == null && props.topicId == null) return 'subject'
  return null
})
const bookSubject = computed(() => props.subject ?? anchorTask.value?.subject ?? (props.topicId != null ? topicsById.value.get(props.topicId)?.subject : undefined) ?? '')
const bookExamId = computed(() => props.examId ?? anchorTask.value?.examId ?? null)

function taskEntry(task: StudyItem, sub: string): BookEntry {
  const topic = task.topicId != null ? topicsById.value.get(task.topicId) ?? null : null
  return { key: topic ? `topic-${topic.id}` : `task-${task.id}`, task, topic, title: task.topicOrSection, sub }
}
const byDate = (a: StudyItem, b: StudyItem) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id - b.id

const entries = computed<BookEntry[]>(() => {
  const s = snapshot.value
  if (!s || !scope.value) return []
  if (scope.value === 'day') {
    const date = anchorTask.value?.scheduledDate
    if (!date) return []
    return visibleItemsOn(date, s)
      .filter((i) => i.status !== 'spillover')
      .sort((a, b) => a.subject.localeCompare(b.subject) || a.id - b.id)
      .map((i) => ({ ...taskEntry(i, i.subject), key: `task-${i.id}` }))
  }
  if (scope.value === 'exam') {
    if (bookExamId.value == null) return []
    return s.items
      .filter((i) => i.examId === bookExamId.value && isStudyTopic(i))
      .sort(byDate)
      .map((i) => ({ ...taskEntry(i, formatDate(i.scheduledDate)), key: `task-${i.id}` }))
  }
  // Subject: one entry per topic (its first task), plus topics that only have a note left.
  const subject = bookSubject.value.toLowerCase()
  const seen = new Set<string>()
  const list: BookEntry[] = []
  for (const i of s.items.filter((x) => x.subject.toLowerCase() === subject && isStudyTopic(x)).sort(byDate)) {
    const e = taskEntry(i, formatDate(i.scheduledDate))
    if (seen.has(e.key)) continue
    seen.add(e.key)
    list.push(e)
  }
  const used = new Set(s.items.map((i) => i.topicId))
  for (const tp of s.topics ?? []) {
    if (tp.subject.toLowerCase() === subject && !used.has(tp.id) && notePreviewText(tp.studyNote)) {
      list.push({ key: `topic-${tp.id}`, task: null, topic: tp, title: tp.name, sub: '' })
    }
  }
  return list
})

const isBook = computed(() => scope.value != null)
const showTicks = computed(() => scope.value === 'day' || scope.value === 'exam')

const focusKey = ref<string | null>(null)
watch(
  () => [props.taskId, props.topicId, props.examId, props.subject, scope.value] as const,
  () => {
    const hit = entries.value.find(
      (e) => (props.taskId != null && e.task?.id === props.taskId) || (props.topicId != null && e.topic?.id === props.topicId)
    )
    focusKey.value = hit?.key ?? null
  },
  { immediate: true }
)
// Falls back to the first topic when nothing (or a removed topic) is picked.
const focused = computed<BookEntry | null>(() => entries.value.find((e) => e.key === focusKey.value) ?? entries.value[0] ?? null)

const targetTask = computed<StudyItem | null>(() => (isBook.value ? focused.value?.task ?? null : anchorTask.value))
const targetTopic = computed<Topic | null>(() => {
  if (isBook.value) return focused.value?.topic ?? null
  const id = anchorTask.value?.topicId ?? props.topicId
  return id != null ? topicsById.value.get(id) ?? null : null
})
const hasTarget = computed(() => !!targetTask.value || !!targetTopic.value)

const bookHeading = computed(() => {
  const count = entries.value.length
  if (scope.value === 'day' && anchorTask.value) return t('ui.book.dayTasks', { date: formatDate(anchorTask.value.scheduledDate), count })
  if (scope.value === 'exam') {
    const exam = snapshot.value?.exams.find((e) => e.id === bookExamId.value)
    if (exam) return t('ui.book.examTasks', { exam: exam.title, count })
  }
  return t('ui.book.subjectTasks', { subject: bookSubject.value, count })
})

function entryHasNote(e: BookEntry): boolean {
  return !!notePreviewText(e.topic?.studyNote || e.task?.notes || '')
}

// --- Note editor ---
const formId = `note-form-${useId()}`
const noteDraft = ref('')
const loadedSerialized = ref('')
const blocks = ref<NoteBlock[]>([])
const editing = ref(false)
const editingTopic = ref(false)
const savingNote = ref(false)
const helperMode = ref<'formula' | 'diagram' | null>(null)
const helperPrompt = ref('')
const helperBusy = ref(false)
const helperError = ref('')

const FORMULA_PRESETS = [
  { label: 'Pythagoras', latex: 'a^2 + b^2 = c^2' },
  { label: 'Quadratic', latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}' },
  { label: 'Speed', latex: 'v = \\frac{s}{t}' }
]
const DIAGRAM_PRESETS = [
  { label: 'Steps', code: 'flowchart TD\n  A[Start] --> B[Step 1]\n  B --> C[Result]' },
  { label: 'Cycle', code: 'flowchart LR\n  A[Stage 1] --> B[Stage 2]\n  B --> C[Stage 3]\n  C --> A' }
]

function htmlToPlain(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h2|h3)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trimEnd()
}

function plainToHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '<br>')
}

function loadEditorFromRaw(raw: string) {
  noteDraft.value = raw
  blocks.value = parseNoteBlocks(raw)
  loadedSerialized.value = serializeNoteBlocks(blocks.value)
  helperMode.value = null
  helperPrompt.value = ''
  helperError.value = ''
}

// Reload only when another note is opened, so ticking a topic does not wipe what is being typed.
watch(
  () => `${targetTopic.value?.id ?? ''}|${targetTask.value?.id ?? ''}`,
  () => {
    const raw = targetTopic.value?.studyNote || targetTask.value?.notes || ''
    loadEditorFromRaw(raw)
    editing.value = !raw.trim()
    editingTopic.value = false
  },
  { immediate: true }
)

const isDirty = computed(() => serializeNoteBlocks(blocks.value) !== loadedSerialized.value)
const hasSavedNote = computed(() => !!noteDraft.value.trim())

/** Grows a textarea with its text, so a note never scrolls inside a small box. */
function autoGrow(el: unknown) {
  if (!(el instanceof HTMLTextAreaElement)) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight + 2}px`
}

function updateTextBlock(id: string, el: HTMLTextAreaElement) {
  autoGrow(el)
  const b = blocks.value.find((x) => x.id === id && x.type === 'text')
  if (b && b.type === 'text') b.html = plainToHtml(el.value)
}

function updateFormulaBlock(id: string, latex: string) {
  const b = blocks.value.find((x) => x.id === id && x.type === 'formula')
  if (b && b.type === 'formula') b.latex = latex
}

function updateDiagramBlock(id: string, code: string) {
  const b = blocks.value.find((x) => x.id === id && x.type === 'diagram')
  if (b && b.type === 'diagram') b.code = code
}

function removeBlock(id: string) {
  blocks.value = blocks.value.filter((b) => b.id !== id)
  if (blocks.value.length === 0) blocks.value = [{ id: makeBlockId(), type: 'text', html: '' }]
}

function appendBlock(block: NoteBlock) {
  // Drop a lone empty text placeholder before appending a visual block, then ensure a text block follows.
  if (blocks.value.length === 1 && blocks.value[0]!.type === 'text' && !stripHtml(blocks.value[0]!.html)) {
    blocks.value = [block, { id: makeBlockId(), type: 'text', html: '' }]
  } else {
    blocks.value.push(block)
  }
}

function openHelper(mode: 'formula' | 'diagram') {
  helperMode.value = helperMode.value === mode ? null : mode
  helperPrompt.value = ''
  helperError.value = ''
}

async function runHelper(mode: 'formula' | 'diagram' | 'summary') {
  const subject = targetTopic.value?.subject ?? targetTask.value?.subject
  const topic = targetTopic.value?.name ?? targetTask.value?.topicOrSection
  const prompt = mode === 'summary' ? `Key study notes for ${topic ?? 'this topic'}` : helperPrompt.value.trim()
  if (!prompt || helperBusy.value) return
  helperBusy.value = true
  helperError.value = ''
  try {
    const res = await api.noteHelper({ mode, prompt, subject, topic, locale: locale.value === 'nl' ? 'nl' : 'en' })
    if (mode === 'formula' && res.latex) {
      appendBlock({ id: makeBlockId(), type: 'formula', latex: res.latex, label: res.label })
      helperMode.value = null
      helperPrompt.value = ''
    } else if (mode === 'diagram' && res.mermaid) {
      appendBlock({ id: makeBlockId(), type: 'diagram', code: res.mermaid, label: res.label })
      helperMode.value = null
      helperPrompt.value = ''
    } else if (mode === 'summary' && res.html) {
      appendBlock({ id: makeBlockId(), type: 'text', html: res.html })
    }
  } catch (e) {
    helperError.value = errorText(e instanceof ApiError ? e.code : 'network')
  } finally {
    helperBusy.value = false
  }
}

async function saveNote() {
  if (savingNote.value) return
  savingNote.value = true
  const serialized = serializeNoteBlocks(blocks.value)
  let ok = false
  if (targetTopic.value) ok = await updateTopic(targetTopic.value.id, { studyNote: serialized })
  else if (targetTask.value) ok = await updateItemNotes(targetTask.value, serialized)
  savingNote.value = false
  if (ok) {
    noteDraft.value = serialized
    loadedSerialized.value = serialized
    editing.value = !hasSavedNote.value
  }
}

// Without a saved note there is nothing to read, so Cancel closes the book (a no-op outside a modal).
function cancelEdit() {
  loadEditorFromRaw(noteDraft.value)
  if (hasSavedNote.value) editing.value = false
  else closeModal()
}

async function openEntry(e: BookEntry) {
  if (e.key === focused.value?.key || savingNote.value) return
  // Keep what was typed: save the open note before turning the page.
  if (editing.value && isDirty.value) await saveNote()
  focusKey.value = e.key
}

// --- Change or remove the open topic (day and exam books) ---
const topicForm = reactive({ title: '', date: '' })
const topicBusy = ref(false)
const topicError = ref('')
const topicMaxDate = computed(() => {
  const exam = snapshot.value?.exams.find((e) => e.id === targetTask.value?.examId)
  return exam ? addDays(exam.examDate, -1) : undefined
})

function startTopicEdit() {
  if (!targetTask.value) return
  topicForm.title = targetTask.value.topicOrSection
  topicForm.date = targetTask.value.scheduledDate
  topicError.value = ''
  editingTopic.value = true
}

async function saveTopicEdit() {
  const task = targetTask.value
  if (!task || topicBusy.value) return
  const title = topicForm.title.trim()
  if (!title || !topicForm.date) {
    topicError.value = t('ui.add.fillAll')
    return
  }
  const patch = {
    ...(title !== task.topicOrSection ? { topicOrSection: title } : {}),
    ...(topicForm.date !== task.scheduledDate ? { scheduledDate: topicForm.date } : {})
  }
  if (!Object.keys(patch).length) {
    editingTopic.value = false
    return
  }
  topicBusy.value = true
  const ok = await updateItem(task, patch)
  topicBusy.value = false
  if (ok) editingTopic.value = false
}

async function removeTopic() {
  const task = targetTask.value
  if (!task || !window.confirm(t('ui.confirmDeleteItem', { topic: task.topicOrSection }))) return
  const ok = await removeItem(task)
  if (ok && !isBook.value) closeModal()
}
</script>

<template>
  <section class="card" :class="isBook ? 'grid gap-6 md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]' : ''">
    <!-- Left page: the topics of this day / exam / subject -->
    <aside
      v-if="isBook"
      class="space-y-3 border-b-2 border-slate-100 pb-4 md:max-h-[78vh] md:overflow-y-auto md:border-r-2 md:border-b-0 md:pr-5 md:pb-0 dark:border-slate-700"
    >
      <p class="px-1 text-sm font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">{{ bookHeading }}</p>
      <p v-if="entries.length === 0" class="py-6 text-base text-slate-500 dark:text-slate-400">{{ t('ui.book.noTopics') }}</p>
      <ul class="max-h-72 space-y-3 overflow-y-auto p-1 md:max-h-none">
        <li v-for="e in entries" :key="e.key" class="flex items-center gap-3">
          <button
            v-if="showTicks && e.task"
            type="button"
            class="flex size-11 shrink-0 items-center justify-center rounded-full border-2 text-lg transition"
            :class="e.task.status === 'done' ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 dark:border-slate-500'"
            :aria-label="e.task.status === 'done' ? t('ui.checklist.untick') : t('ui.checklist.tick')"
            @click="toggleDone(e.task)"
          >
            <span v-if="e.task.status === 'done'">✓</span>
          </button>
          <button
            type="button"
            class="flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-2xl px-4 py-3 text-left transition"
            :class="
              e.key === focused?.key
                ? 'bg-indigo-100 text-indigo-900 ring-2 ring-indigo-400 dark:bg-indigo-900/50 dark:text-indigo-100'
                : 'bg-slate-50 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900/50 dark:ring-slate-700 dark:hover:bg-slate-700/60'
            "
            :aria-current="e.key === focused?.key ? 'true' : undefined"
            :disabled="savingNote"
            @click="openEntry(e)"
          >
            <span class="min-w-0 flex-1 space-y-0.5">
              <span class="block text-base font-semibold leading-snug break-words" :class="{ 'line-through opacity-60': e.task?.status === 'done' }">{{ e.title }}</span>
              <span v-if="e.sub" class="block truncate text-sm text-slate-500 dark:text-slate-400">{{ e.sub }}</span>
            </span>
            <span v-if="entryHasNote(e)" aria-hidden="true" class="shrink-0 text-base">📝</span>
          </button>
        </li>
      </ul>
    </aside>

    <!-- Right page: the note -->
    <div v-if="hasTarget" class="min-w-0 space-y-5">
      <form v-if="editingTopic" class="space-y-2" @submit.prevent="saveTopicEdit" @keydown.esc="editingTopic = false">
        <div class="flex flex-wrap gap-2">
          <input v-model="topicForm.title" class="input min-w-0 flex-1" :aria-label="t('ui.draft.topic')" />
          <input v-model="topicForm.date" type="date" class="input !w-auto" :min="today" :max="topicMaxDate" :aria-label="t('ui.draft.date')" />
        </div>
        <p v-if="topicError" class="text-xs font-medium text-rose-600 dark:text-rose-300" role="alert">{{ topicError }}</p>
        <div class="flex justify-end gap-2">
          <button class="btn btn-soft !min-h-10 text-xs" type="button" @click="editingTopic = false">{{ t('ui.cancel') }}</button>
          <button class="btn btn-primary !min-h-10 text-xs" type="submit" :disabled="topicBusy">{{ t('ui.save') }}</button>
        </div>
      </form>
      <div v-else class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0">
          <p class="text-sm font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {{ targetTopic?.subject ?? targetTask?.subject }}
            <span v-if="targetTask"> · {{ formatDate(targetTask.scheduledDate) }}</span>
          </p>
          <h2 class="mt-1 text-2xl font-extrabold">{{ targetTask?.topicOrSection ?? targetTopic?.name }}</h2>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <template v-if="editing">
            <button class="btn btn-soft !min-h-11 !px-4 text-sm" type="button" @click="cancelEdit">{{ t('ui.cancel') }}</button>
            <button class="btn btn-primary !min-h-11 !px-6 text-sm" type="submit" :form="formId" :disabled="savingNote">💾 {{ t('ui.save') }}</button>
          </template>
          <button v-else-if="hasSavedNote" class="btn btn-primary !min-h-11 !px-4 text-sm" type="button" @click="editing = true">
            ✏️ {{ t('ui.edit') }}
          </button>
          <template v-if="showTicks && targetTask">
            <button class="btn btn-soft !min-h-11 !px-3 text-sm" type="button" :aria-label="t('ui.book.changeTopic')" :title="t('ui.book.changeTopic')" @click="startTopicEdit">✎</button>
            <button class="btn btn-danger !min-h-11 !px-3 text-sm" type="button" :aria-label="t('ui.remove')" :title="t('ui.remove')" @click="removeTopic">🗑</button>
          </template>
        </div>
      </div>

      <form v-if="editing" :id="formId" class="space-y-3" @submit.prevent="saveNote">
        <!-- Kid-friendly toolbar: Formula, Diagram, AI Study Notes -->
        <div class="flex flex-wrap items-center gap-2">
          <button
            class="btn !min-h-10 !px-3 text-sm"
            :class="helperMode === 'formula' ? 'btn-primary' : 'btn-soft'"
            type="button"
            :disabled="helperBusy"
            @click="openHelper('formula')"
          >
            ∑ {{ t('ui.book.addFormula') }}
          </button>
          <button
            class="btn !min-h-10 !px-3 text-sm"
            :class="helperMode === 'diagram' ? 'btn-primary' : 'btn-soft'"
            type="button"
            :disabled="helperBusy"
            @click="openHelper('diagram')"
          >
            ◇ {{ t('ui.book.addDiagram') }}
          </button>
          <button class="btn btn-soft !min-h-10 !px-3 text-sm" type="button" :disabled="helperBusy" @click="runHelper('summary')">
            ✨ {{ t('ui.book.aiSummary') }}
          </button>
        </div>

        <!-- Formula / Diagram plain-words helper drawer -->
        <div v-if="helperMode" class="space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-3 dark:border-indigo-800 dark:bg-indigo-950/25">
          <p class="text-xs font-semibold text-slate-700 dark:text-slate-200">
            {{ helperMode === 'formula' ? t('ui.book.formulaPromptLabel') : t('ui.book.diagramPromptLabel') }}
          </p>
          <div class="flex flex-wrap gap-2">
            <input
              v-model="helperPrompt"
              class="input min-w-0 flex-1 text-sm"
              :placeholder="helperMode === 'formula' ? t('ui.book.formulaPlaceholder') : t('ui.book.diagramPlaceholder')"
              @keydown.enter.prevent="runHelper(helperMode)"
            />
            <button
              class="btn btn-primary !min-h-10 !px-3 text-xs"
              type="button"
              :disabled="helperBusy || !helperPrompt.trim()"
              @click="runHelper(helperMode)"
            >
              {{ helperBusy ? '…' : helperMode === 'formula' ? t('ui.book.aiWrite') : t('ui.book.aiDraw') }}
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 text-xs">
            <span class="text-slate-500 dark:text-slate-400">{{ t('ui.book.quickPick') }}</span>
            <template v-if="helperMode === 'formula'">
              <button
                v-for="p in FORMULA_PRESETS"
                :key="p.label"
                type="button"
                class="rounded-full bg-white px-2.5 py-1 font-medium text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50 dark:bg-slate-800 dark:text-indigo-200 dark:ring-indigo-700"
                @click="appendBlock({ id: makeBlockId(), type: 'formula', latex: p.latex, label: p.label }); helperMode = null"
              >
                ∑ {{ p.label }}
              </button>
            </template>
            <template v-else>
              <button
                v-for="p in DIAGRAM_PRESETS"
                :key="p.label"
                type="button"
                class="rounded-full bg-white px-2.5 py-1 font-medium text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-50 dark:bg-slate-800 dark:text-emerald-200 dark:ring-emerald-700"
                @click="appendBlock({ id: makeBlockId(), type: 'diagram', code: p.code, label: p.label }); helperMode = null"
              >
                ◇ {{ p.label }}
              </button>
            </template>
          </div>
        </div>

        <p v-if="helperError" class="text-xs font-medium text-rose-600 dark:text-rose-300" role="alert">{{ helperError }}</p>

        <!-- Structured blocks: text, formula, diagram -->
        <div class="space-y-2.5">
          <template v-for="block in blocks" :key="block.id">
            <textarea
              v-if="block.type === 'text'"
              :ref="autoGrow"
              rows="15"
              :value="htmlToPlain(block.html)"
              class="note-page block w-full resize-none overflow-hidden placeholder:text-slate-400"
              :placeholder="t('ui.book.canvasPlaceholder')"
              @input="updateTextBlock(block.id, $event.target as HTMLTextAreaElement)"
            />
            <NoteFormulaBlock
              v-else-if="block.type === 'formula'"
              :latex="block.latex"
              :label="block.label"
              @update="updateFormulaBlock(block.id, $event)"
              @remove="removeBlock(block.id)"
            />
            <NoteDiagramBlock
              v-else
              :code="block.code"
              :label="block.label"
              @update="updateDiagramBlock(block.id, $event)"
              @remove="removeBlock(block.id)"
            />
          </template>
        </div>
      </form>

      <div v-else class="note-page !bg-none">
        <RichNoteView :content="noteDraft" />
      </div>
    </div>
    <p v-else-if="!isBook" class="py-6 text-center text-sm text-slate-500 dark:text-slate-400">{{ t('ui.book.noTopics') }}</p>
  </section>
</template>
