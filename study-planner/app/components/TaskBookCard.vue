<script setup lang="ts">
import type { StudyItem, Topic } from '#shared/types/planner'
import { addDays } from '#shared/utils/dates'
import { insertNoteBlock, makeBlockId, MARKER_COLORS, MAX_NOTE_CHARS, noteOf, notePreviewText, noteSummary, parseNoteBlocks, revisionSources, serializeNoteBlocks, topicsWithOnlyANote, withTextAround, type NoteBlock, type NoteDraft } from '#shared/utils/notes'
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
const { snapshot, today, agentEnabled, reload, onNoteDraft, pendingDraft, toggleDone, updateItem, updateItemNotes, removeItem, updateTopic, closeModal, notify } = usePlanner()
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
  for (const tp of topicsWithOnlyANote(s.items, s.topics)) {
    if (tp.subject.toLowerCase() === subject) list.push({ key: `topic-${tp.id}`, task: null, topic: tp, title: tp.name, sub: '' })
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

const rawNote = (task: StudyItem | null, topic: Topic | null) => (task ? noteOf(task, snapshot.value?.topics) : topic?.studyNote ?? '')

function entryHasNote(e: BookEntry): boolean {
  return !!notePreviewText(rawNote(e.task, e.topic))
}

// --- Note editor ---
const formId = `note-form-${useId()}`
const noteDraft = ref('')
const loadedSerialized = ref('')
const blocks = ref<NoteBlock[]>([])
// Where the student last was in a text box (kept while they use the toolbar): a formula or diagram goes there.
let cursor: { id: string; range: Range } | null = null
const editorEl = ref<HTMLElement | null>(null)
const editingTopic = ref(false)
const savingNote = ref(false)
const helperMode = ref<'formula' | 'diagram' | 'notes' | null>(null)
/** The note before "Tidy up" or a draft from Levi, for Undo. Cleared once the note is saved or another note is opened. */
const beforeTidy = shallowRef<NoteBlock[] | null>(null)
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

function loadEditorFromRaw(raw: string) {
  noteDraft.value = raw
  blocks.value = withTextAround(parseNoteBlocks(raw))
  loadedSerialized.value = serializeNoteBlocks(blocks.value)
  cursor = null
  beforeTidy.value = null
  helperMode.value = null
  helperPrompt.value = ''
  helperError.value = ''
}

/** Whether the open note is the one this draft is for. Tasks of one topic share its note. */
function isOpenNote(d: NoteDraft, task = targetTask.value, topic = targetTopic.value): boolean {
  const topicId = d.topicId ?? snapshot.value?.items.find((i) => i.id === d.taskId)?.topicId
  return (d.taskId != null && task?.id === d.taskId) || (topicId != null && topic?.id === topicId)
}

function showDraft(d: NoteDraft) {
  beforeTidy.value = blocks.value
  blocks.value = insertNoteBlock(blocks.value, d.blocks, splitAtCursor())
  cursor = null
  const first = d.blocks[0]?.id
  void nextTick(() => editorEl.value?.querySelector(`[data-block-id="${first}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
}

/** A draft from Levi while this book is open. False when its note is not in this book. */
onNoteDraft(async (d) => {
  if (!isOpenNote(d)) {
    const entry = entries.value.find((e) => isOpenNote(d, e.task, e.topic))
    if (entry) {
      await openEntry(entry)
      await nextTick() // the editor loads that note first
    }
    else if (isDirty.value) await saveNote() // another book opens over this one: keep what was typed
  }
  if (!isOpenNote(d)) return false
  showDraft(d)
  return true
})

// Reload only when another note is opened, so ticking a topic does not wipe what is being typed.
watch(
  () => `${targetTopic.value?.id ?? ''}|${targetTask.value?.id ?? ''}`,
  () => {
    loadEditorFromRaw(rawNote(targetTask.value, targetTopic.value))
    editingTopic.value = false
    if (pendingDraft.value && isOpenNote(pendingDraft.value)) {
      showDraft(pendingDraft.value)
      pendingDraft.value = null
    }
  },
  { immediate: true }
)

const isDirty = computed(() => serializeNoteBlocks(blocks.value) !== loadedSerialized.value)
const hasContent = computed(() => !!serializeNoteBlocks(blocks.value))

function updateTextBlock(id: string, html: string) {
  const b = blocks.value.find((x) => x.id === id && x.type === 'text')
  if (b && b.type === 'text') b.html = html
}

function textBoxOf(node: Node | null): HTMLElement | null {
  const el = node instanceof HTMLElement ? node : node?.parentElement
  const box = el?.closest<HTMLElement>('[data-block-id]') ?? null
  return box && editorEl.value?.contains(box) ? box : null
}

function rememberCursor() {
  const sel = document.getSelection()
  if (!sel?.rangeCount) return
  const range = sel.getRangeAt(0)
  const box = textBoxOf(range.startContainer)
  if (box?.dataset.blockId) cursor = { id: box.dataset.blockId, range: range.cloneRange() }
}

onMounted(() => document.addEventListener('selectionchange', rememberCursor))
onBeforeUnmount(() => document.removeEventListener('selectionchange', rememberCursor))

/** The text box's HTML before and after the cursor, formatting kept. */
function splitAtCursor(): { id: string; before: string; after: string } | null {
  if (!cursor) return null
  const box = editorEl.value?.querySelector<HTMLElement>(`[data-block-id="${cursor.id}"]`)
  if (!box || !box.contains(cursor.range.startContainer)) return null
  const html = (r: Range) => {
    const div = document.createElement('div')
    div.appendChild(r.cloneContents())
    return div.innerHTML
  }
  const before = document.createRange()
  before.selectNodeContents(box)
  before.setEnd(cursor.range.startContainer, cursor.range.startOffset)
  const after = document.createRange()
  after.selectNodeContents(box)
  after.setStart(cursor.range.endContainer, cursor.range.endOffset)
  return { id: cursor.id, before: html(before), after: html(after) }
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
  blocks.value = withTextAround(blocks.value.filter((b) => b.id !== id))
  cursor = null
}

function insertBlock(block: NoteBlock | NoteBlock[]) {
  const added = Array.isArray(block) ? block : [block]
  blocks.value = insertNoteBlock(blocks.value, added, splitAtCursor())
  // Carry on typing right after what was inserted.
  const next = blocks.value[blocks.value.findIndex((b) => b.id === added.at(-1)?.id) + 1]
  if (next) focusBox(next.id)
}

function focusBox(id: string) {
  void nextTick(() => {
    const box = editorEl.value?.querySelector<HTMLElement>(`[data-block-id="${id}"]`)
    if (!box) return
    box.focus({ preventScroll: true })
    const r = document.createRange()
    r.setStart(box, 0)
    r.collapse(true)
    document.getSelection()?.removeAllRanges()
    document.getSelection()?.addRange(r)
    box.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  })
}

// ----- Formatting: bold, italic, underline, marker -----

/** The text box the selection is in, or null (then the toolbar does nothing). */
function selectedBox(): HTMLElement | null {
  const sel = document.getSelection()
  return sel?.rangeCount ? textBoxOf(sel.getRangeAt(0).commonAncestorContainer) : null
}

function format(command: 'bold' | 'italic' | 'underline' | 'insertUnorderedList' | 'insertOrderedList') {
  if (selectedBox()) document.execCommand(command)
}

function changed(box: HTMLElement) {
  box.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Colours the selected text like a marker; `null` takes the marker off. */
function marker(color: (typeof MARKER_COLORS)[number] | null) {
  const box = selectedBox()
  const sel = document.getSelection()
  if (!box || !sel?.rangeCount) return
  const range = sel.getRangeAt(0)
  for (const m of [...box.querySelectorAll('mark')]) {
    if (range.intersectsNode(m)) m.replaceWith(...m.childNodes)
  }
  if (color && !range.collapsed) {
    const mark = document.createElement('mark')
    mark.className = `hl-${color}`
    mark.appendChild(range.extractContents())
    range.insertNode(mark)
    sel.removeAllRanges()
    const after = document.createRange()
    after.setStartAfter(mark)
    sel.addRange(after)
  }
  box.normalize()
  changed(box)
}

function openHelper(mode: 'formula' | 'diagram' | 'notes') {
  helperMode.value = helperMode.value === mode ? null : mode
  helperPrompt.value = ''
  helperError.value = ''
}

async function runHelper(mode: 'formula' | 'diagram' | 'write' | 'rewrite') {
  const subject = targetTopic.value?.subject ?? targetTask.value?.subject
  const topic = targetTopic.value?.name ?? targetTask.value?.topicOrSection
  const prompt = helperPrompt.value.trim()
  const note = serializeNoteBlocks(blocks.value)
  if (helperBusy.value || (mode === 'rewrite' ? !note : !prompt)) return
  helperBusy.value = true
  helperError.value = ''
  try {
    const res = await api.noteHelper({ mode, prompt, note: mode === 'formula' || mode === 'diagram' ? '' : note, subject, topic, locale: locale.value === 'nl' ? 'nl' : 'en' })
    if (mode === 'formula' && res.latex) {
      insertBlock({ id: makeBlockId(), type: 'formula', latex: res.latex, label: res.label })
    } else if (mode === 'diagram' && res.mermaid) {
      insertBlock({ id: makeBlockId(), type: 'diagram', code: res.mermaid, label: res.label })
    } else if (mode === 'write' && res.blocks?.length) {
      insertBlock(res.blocks)
    } else if (mode === 'rewrite' && res.blocks?.length) {
      beforeTidy.value = blocks.value
      blocks.value = withTextAround(res.blocks)
      cursor = null
    } else return
    helperMode.value = null
    helperPrompt.value = ''
  } catch (e) {
    reportClientError('caught', e)
    helperError.value = errorText(e instanceof ApiError ? e.code : 'network')
  } finally {
    helperBusy.value = false
  }
}

// --- Revision note: the AI part, made from the notes on the exam's topics ---
const revisionTask = computed(() => (targetTask.value?.kind === 'revision' && agentEnabled.value ? targetTask.value : null))
const sources = computed(() => (revisionTask.value && snapshot.value ? revisionSources(revisionTask.value, snapshot.value) : null))
const summary = computed(() => (revisionTask.value ? noteSummary(rawNote(revisionTask.value, null)) : null))
const summaryNote = computed(() => (summary.value ? serializeNoteBlocks(summary.value.blocks) : ''))
const summaryOld = computed(() => !!sources.value?.topics.length && summary.value?.from !== sources.value.from)
const summaryBusy = ref(false)
const summaryFailed = ref(false)

async function updateSummary() {
  const task = revisionTask.value
  if (!task || summaryBusy.value) return
  summaryBusy.value = true
  summaryFailed.value = false
  try {
    if ((await api.revisionSummary(task.id)).updated) await reload()
  } catch (e) {
    reportClientError('caught', e)
    summaryFailed.value = true
  } finally {
    summaryBusy.value = false
  }
}

// When the revision note opens and the topic notes changed since the last summary. After a failure only the button tries again.
watch(
  () => (summaryOld.value ? `${revisionTask.value?.id}|${sources.value?.from}` : ''),
  (stale) => {
    summaryFailed.value = false
    const exam = snapshot.value?.exams.find((e) => e.id === revisionTask.value?.examId)
    if (stale && exam && exam.examDate >= today.value) void updateSummary()
  },
  { immediate: true }
)

/** Puts the note back as it was before "Tidy up" or a draft from Levi. */
function undoTidy() {
  if (!beforeTidy.value) return
  blocks.value = beforeTidy.value
  beforeTidy.value = null
  cursor = null
}

async function saveNote() {
  if (savingNote.value) return
  const own = serializeNoteBlocks(blocks.value)
  if (own.length > MAX_NOTE_CHARS) return notify(errorText('note_too_long'))
  const serialized = serializeNoteBlocks(blocks.value, noteSummary(rawNote(targetTask.value, targetTopic.value)))
  savingNote.value = true
  let ok = false
  if (targetTopic.value) ok = await updateTopic(targetTopic.value.id, { studyNote: serialized })
  else if (targetTask.value) ok = await updateItemNotes(targetTask.value, serialized)
  savingNote.value = false
  if (ok) {
    noteDraft.value = serialized
    loadedSerialized.value = own
    beforeTidy.value = null
  }
}

/** Puts the note back as it was last saved. */
function cancelEdit() {
  loadEditorFromRaw(noteDraft.value)
}

async function openEntry(e: BookEntry) {
  if (e.key === focused.value?.key || savingNote.value) return
  // Keep what was typed: save the open note before turning the page.
  if (isDirty.value) await saveNote()
  if (isDirty.value) return // not saved: stay here, so nothing typed is lost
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
  <section
    class="card"
    v-bind="uiWidget('TaskBookCard', { taskId: targetTask?.id, topicId: targetTopic?.id, examId: scope === 'exam' ? bookExamId : null, subject: scope === 'subject' ? bookSubject : null })"
    :class="isBook ? 'grid gap-5 md:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]' : ''"
  >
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
    <div v-if="hasTarget" class="min-w-0 space-y-2">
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
      <!-- One compact title line -->
      <p v-else class="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span class="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          {{ targetTopic?.subject ?? targetTask?.subject }}<span v-if="targetTask"> · {{ formatDate(targetTask.scheduledDate) }}</span>
        </span>
        <span class="min-w-0 text-xl font-extrabold">{{ targetTask?.topicOrSection ?? targetTopic?.name }}</span>
      </p>

      <form :id="formId" :data-ui-saved="!isDirty && !helperPrompt.trim()" class="space-y-2" @submit.prevent="saveNote">
        <!-- One toolbar line: add (formula, diagram, AI) · text style · marker · save. mousedown.prevent keeps the
             selection in the note while a format button is pressed. -->
        <div class="flex flex-wrap items-center gap-1" role="toolbar" :aria-label="t('ui.book.formatting')">
          <button
            class="btn !min-h-9 !px-2.5 !text-sm"
            :class="helperMode === 'formula' ? 'btn-primary' : 'btn-soft'"
            type="button"
            :disabled="helperBusy"
            :title="t('ui.book.addFormula')"
            @click="openHelper('formula')"
          >
            ∑ <span class="hidden xl:inline">{{ t('ui.book.addFormula') }}</span>
          </button>
          <button
            class="btn !min-h-9 !px-2.5 !text-sm"
            :class="helperMode === 'diagram' ? 'btn-primary' : 'btn-soft'"
            type="button"
            :disabled="helperBusy"
            :title="t('ui.book.addDiagram')"
            @click="openHelper('diagram')"
          >
            ◇ <span class="hidden xl:inline">{{ t('ui.book.addDiagram') }}</span>
          </button>
          <button
            class="btn !min-h-9 !px-2.5 !text-sm"
            :class="helperMode === 'notes' ? 'btn-primary' : 'btn-soft'"
            type="button"
            :disabled="helperBusy"
            :title="t('ui.book.aiSummary')"
            @click="openHelper('notes')"
          >
            ✨ {{ t('ui.book.aiShort') }}
          </button>
          <button v-if="beforeTidy" class="btn btn-soft !min-h-9 !px-2.5 !text-sm" type="button" :disabled="helperBusy" :title="t('ui.book.undoTidy')" @click="undoTidy">↶</button>
          <span class="mx-0.5 h-6 w-px bg-slate-200 dark:bg-slate-600" aria-hidden="true" />
          <button class="btn btn-soft !min-h-9 !w-9 !px-0 !text-sm font-bold" type="button" :title="t('ui.book.bold')" :aria-label="t('ui.book.bold')" @mousedown.prevent @click="format('bold')">B</button>
          <button class="btn btn-soft !min-h-9 !w-9 !px-0 !text-sm italic" type="button" :title="t('ui.book.italic')" :aria-label="t('ui.book.italic')" @mousedown.prevent @click="format('italic')">I</button>
          <button class="btn btn-soft !min-h-9 !w-9 !px-0 !text-sm underline" type="button" :title="t('ui.book.underline')" :aria-label="t('ui.book.underline')" @mousedown.prevent @click="format('underline')">U</button>
          <button class="btn btn-soft !min-h-9 !w-9 !px-0 !text-sm" type="button" :title="t('ui.book.bullets')" :aria-label="t('ui.book.bullets')" @mousedown.prevent @click="format('insertUnorderedList')">•≡</button>
          <button class="btn btn-soft !min-h-9 !w-9 !px-0 !text-sm" type="button" :title="t('ui.book.numbered')" :aria-label="t('ui.book.numbered')" @mousedown.prevent @click="format('insertOrderedList')">1≡</button>
          <span class="mx-0.5 h-6 w-px bg-slate-200 dark:bg-slate-600" aria-hidden="true" />
          <button
            v-for="c in MARKER_COLORS"
            :key="c"
            type="button"
            class="size-7 rounded-full ring-1 ring-slate-300 transition hover:scale-110 dark:ring-slate-600"
            :class="`hl-${c}`"
            :title="t(`ui.book.markerColor.${c}`)"
            :aria-label="t(`ui.book.markerColor.${c}`)"
            @mousedown.prevent
            @click="marker(c)"
          />
          <button class="btn btn-soft !min-h-9 !w-9 !px-0 !text-sm" type="button" :title="t('ui.book.noMarker')" :aria-label="t('ui.book.noMarker')" @mousedown.prevent @click="marker(null)">⌫</button>
          <span class="ml-auto flex items-center gap-1">
            <template v-if="showTicks && targetTask">
              <button class="btn btn-soft !min-h-9 !w-9 !px-0 !text-sm" type="button" :aria-label="t('ui.book.changeTopic')" :title="t('ui.book.changeTopic')" @click="startTopicEdit">✎</button>
              <button class="btn btn-danger !min-h-9 !w-9 !px-0 !text-sm" type="button" :aria-label="t('ui.remove')" :title="t('ui.remove')" @click="removeTopic">🗑</button>
            </template>
            <button class="btn btn-soft !min-h-9 !px-3 !text-sm" type="button" :disabled="!isDirty || savingNote" @click="cancelEdit">{{ t('ui.cancel') }}</button>
            <button class="btn btn-primary !min-h-9 !px-4 !text-sm" type="submit" :disabled="!isDirty || savingNote">💾 {{ t('ui.save') }}</button>
          </span>
        </div>

        <!-- AI notes: write what the student asks for (at the cursor), or tidy up the whole note -->
        <div v-if="helperMode === 'notes'" class="space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-3 dark:border-indigo-800 dark:bg-indigo-950/25">
          <p class="text-xs font-semibold text-slate-700 dark:text-slate-200">{{ t('ui.book.writeLabel') }}</p>
          <div class="flex flex-wrap gap-2">
            <input
              v-model="helperPrompt"
              class="input min-w-0 flex-1 text-sm"
              :placeholder="t('ui.book.writePlaceholder')"
              @keydown.enter.prevent="runHelper('write')"
            />
            <button class="btn btn-primary !min-h-10 !px-3 text-xs" type="button" :disabled="helperBusy || !helperPrompt.trim()" @click="runHelper('write')">
              {{ helperBusy ? '…' : `✍️ ${t('ui.book.writeButton')}` }}
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-2 border-t border-indigo-100 pt-2 dark:border-indigo-900">
            <button class="btn btn-soft !min-h-10 !px-3 text-xs" type="button" :disabled="helperBusy || !hasContent" @click="runHelper('rewrite')">
              {{ helperBusy ? '…' : `✨ ${t('ui.book.tidyButton')}` }}
            </button>
            <span class="text-xs text-slate-500 dark:text-slate-400">{{ t('ui.book.tidyHint') }}</span>
          </div>
        </div>

        <!-- Formula / Diagram plain-words helper drawer -->
        <div v-if="helperMode === 'formula' || helperMode === 'diagram'" class="space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-3 dark:border-indigo-800 dark:bg-indigo-950/25">
          <p class="text-xs font-semibold text-slate-700 dark:text-slate-200">
            {{ helperMode === 'formula' ? t('ui.book.formulaPromptLabel') : t('ui.book.diagramPromptLabel') }}
          </p>
          <div class="flex flex-wrap gap-2">
            <input
              v-model="helperPrompt"
              class="input min-w-0 flex-1 text-sm"
              :placeholder="helperMode === 'formula' ? t('ui.book.formulaPlaceholder') : t('ui.book.diagramPlaceholder')"
              @keydown.enter.prevent="runHelper(helperMode === 'formula' ? 'formula' : 'diagram')"
            />
            <button
              class="btn btn-primary !min-h-10 !px-3 text-xs"
              type="button"
              :disabled="helperBusy || !helperPrompt.trim()"
              @click="runHelper(helperMode === 'formula' ? 'formula' : 'diagram')"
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
                @click="insertBlock({ id: makeBlockId(), type: 'formula', latex: p.latex, label: p.label }); helperMode = null"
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
                @click="insertBlock({ id: makeBlockId(), type: 'diagram', code: p.code, label: p.label }); helperMode = null"
              >
                ◇ {{ p.label }}
              </button>
            </template>
          </div>
        </div>

        <p v-if="helperError" class="text-xs font-medium text-rose-600 dark:text-rose-300" role="alert">{{ helperError }}</p>

        <!-- Structured blocks: text, formula, diagram. They scroll on their own, so the buttons above stay in view.
             A text box is the full page only while the note is just text. -->
        <div ref="editorEl" class="max-h-[calc(100dvh-15rem)] min-h-64 space-y-2.5 overflow-y-auto overscroll-contain pr-1">
          <!-- Revision note: what the AI made of the topic notes. Not editable, so an update never touches the student's own text. -->
          <div v-if="sources && (summary || sources.topics.length || sources.missing.length)" class="space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-3 dark:border-indigo-800 dark:bg-indigo-950/25">
            <div class="flex flex-wrap items-center gap-2">
              <p class="text-sm font-bold">✨ {{ t('ui.book.summaryTitle') }}</p>
              <p v-if="summaryBusy" class="text-sm text-slate-600 dark:text-slate-300" role="status">{{ t('ui.book.summaryBusy') }}</p>
              <button v-else-if="summaryOld" class="btn btn-soft ml-auto !min-h-10 !px-3 text-xs" type="button" @click="updateSummary">{{ t(summary ? 'ui.book.summaryUpdate' : 'ui.book.summaryMake') }}</button>
            </div>
            <p v-if="summaryFailed" class="text-xs font-medium text-rose-600 dark:text-rose-300" role="alert">{{ t('ui.book.summaryFailed') }}</p>
            <RichNoteView v-if="summaryNote" :content="summaryNote" />
            <p v-if="sources.missing.length" class="text-sm text-slate-600 dark:text-slate-300">{{ t('ui.book.summaryMissing', { topics: sources.missing.join(', ') }) }}</p>
          </div>
          <template v-for="block in blocks" :key="block.id">
            <NoteTextBlock
              v-if="block.type === 'text'"
              :block-id="block.id"
              :html="block.html"
              :page="blocks.length === 1"
              :placeholder="blocks.length === 1 ? t('ui.book.canvasPlaceholder') : ''"
              @update="updateTextBlock(block.id, $event)"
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
    </div>
    <p v-else-if="!isBook" class="py-6 text-center text-sm text-slate-500 dark:text-slate-400">{{ t('ui.book.noTopics') }}</p>
  </section>
</template>
