<script setup lang="ts">
import type { StudyItem, Topic } from '#shared/types/planner'
import { makeBlockId, notePreviewText, parseNoteBlocks, serializeNoteBlocks, stripHtml, type NoteBlock } from '#shared/utils/notes'
import { colorForSubject } from '#shared/utils/palette'
import { isStudyTopic } from '#shared/utils/workload'
import { ApiError } from '~/composables/useApi'

// Full TaskBookCard component (04-components.md, 07-pages.md):
// - When given `taskId` or `topicId` (e.g. inside a modal), focuses on editing/reading that note
//   with text, formula (NoteFormulaBlock) and diagram (NoteDiagramBlock) blocks + AI helper.
// - When rendered on /notes without a locked id, browses subjects & topics with search, filter, rename, delete and edit.
const props = defineProps<{
  taskId?: number
  topicId?: number
  subject?: string
}>()
const emit = defineEmits<{ select: [target: { topicId?: number; taskId?: number }] }>()

const { t, locale } = useI18n()
const api = useApi()
const { snapshot, updateItemNotes, updateItem, removeItem, addTopic, updateTopic, deleteTopic } = usePlanner()
const { formatDate, errorText } = useUiText()

const isSingleTarget = computed(() => props.taskId != null || props.topicId != null)

// --- Single-item / single-topic editor mode ---
const targetTask = computed<StudyItem | null>(() => {
  const items = snapshot.value?.items ?? []
  if (props.taskId != null) return items.find((i) => i.id === props.taskId) ?? null
  if (props.topicId != null) return items.find((i) => i.topicId === props.topicId) ?? null
  return null
})

const targetTopic = computed<Topic | null>(() => {
  const topics = snapshot.value?.topics ?? []
  if (props.topicId != null) return topics.find((tp) => tp.id === props.topicId) ?? null
  if (targetTask.value?.topicId != null) return topics.find((tp) => tp.id === targetTask.value!.topicId) ?? null
  return null
})

const noteDraft = ref('')
const blocks = ref<NoteBlock[]>([])
const editing = ref(false)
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
  helperMode.value = null
  helperPrompt.value = ''
  helperError.value = ''
}

watch(
  [targetTopic, targetTask],
  ([tp, it]) => {
    const raw = tp?.studyNote || it?.notes || ''
    loadEditorFromRaw(raw)
    editing.value = !raw.trim()
  },
  { immediate: true }
)

function updateTextBlock(id: string, value: string) {
  const b = blocks.value.find((x) => x.id === id && x.type === 'text')
  if (b && b.type === 'text') b.html = plainToHtml(value)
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
    editing.value = false
  }
}

// --- Browser mode (/notes) ---
const selectedSubject = ref<string>(props.subject || '__all__')
const search = ref('')
const onlyWithNotes = ref(false)
const activeKey = ref<string | null>(null)
const editingId = ref<number | null>(null)
const editTitle = ref('')
const editBusy = ref(false)

watch(
  () => props.subject,
  (s) => {
    if (s) selectedSubject.value = s
  }
)

const noteItems = computed(() => (snapshot.value?.items ?? []).filter(isStudyTopic))

const subjects = computed(() => {
  const names = new Set([...noteItems.value.map((i) => i.subject), ...looseTopics.value.map((tp) => tp.subject)])
  return [...names].sort((a, b) => a.localeCompare(b))
})

/** Notes on a topic that has no task (any more). */
const looseTopics = computed(() => {
  const used = new Set((snapshot.value?.items ?? []).map((i) => i.topicId))
  return (snapshot.value?.topics ?? []).filter((tp) => !used.has(tp.id) && notePreviewText(tp.studyNote))
})
const visibleLooseTopics = computed(() => {
  const q = search.value.trim().toLowerCase()
  return looseTopics.value.filter(
    (tp) =>
      (selectedSubject.value === '__all__' || tp.subject.toLowerCase() === selectedSubject.value.toLowerCase()) &&
      (!q || `${tp.subject} ${tp.name} ${notePreviewText(tp.studyNote)}`.toLowerCase().includes(q))
  )
})

function selectTopic(topic: Topic) {
  activeKey.value = `topic-${topic.id}`
  emit('select', { topicId: topic.id })
}

async function confirmRemoveTopic(topic: Topic) {
  if (!window.confirm(t('ui.confirmDeleteItem', { topic: topic.name }))) return
  await deleteTopic(topic.id)
}

// New note: subject, topic and text in one form with one Save.
const adding = ref(false)
const addBusy = ref(false)
const newNote = reactive({ subject: '', name: '', text: '' })
async function submitNewNote() {
  const subject = newNote.subject.trim()
  const name = newNote.name.trim()
  if (!subject || !name || addBusy.value) return
  addBusy.value = true
  const topic = await addTopic(subject, name)
  const text = newNote.text.trim()
  // The topic may exist already: its note is kept and the new text goes below it.
  const note = topic && text ? serializeNoteBlocks([...parseNoteBlocks(topic.studyNote), { id: makeBlockId(), type: 'text', html: plainToHtml(text) }]) : ''
  const ok = !!topic && (!note || (await updateTopic(topic.id, { studyNote: note })))
  addBusy.value = false
  if (!topic || !ok) return
  newNote.name = ''
  newNote.text = ''
  adding.value = false
  selectTopic(topic)
}
function toggleAdd() {
  adding.value = !adding.value
  if (adding.value && !newNote.subject && selectedSubject.value !== '__all__') newNote.subject = selectedSubject.value
}

const topicsById = computed(() => new Map((snapshot.value?.topics ?? []).map((tp) => [tp.id, tp])))

function itemNote(item: StudyItem): string {
  const topicNote = item.topicId != null ? topicsById.value.get(item.topicId)?.studyNote : ''
  return topicNote || item.notes || ''
}

const grouped = computed(() => {
  const q = search.value.trim().toLowerCase()
  const items = noteItems.value.filter((i) => {
    if (selectedSubject.value !== '__all__' && i.subject.toLowerCase() !== selectedSubject.value.toLowerCase()) return false
    const preview = notePreviewText(itemNote(i))
    if (onlyWithNotes.value && !preview) return false
    if (q && !`${i.subject} ${i.topicOrSection} ${preview}`.toLowerCase().includes(q)) return false
    return true
  })
  const map = new Map<string, StudyItem[]>()
  for (const it of items) {
    const arr = map.get(it.subject) ?? []
    arr.push(it)
    map.set(it.subject, arr)
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([subject, list]) => ({
      subject,
      color: snapshot.value?.exams.find((e) => e.subject === subject)?.color ?? colorForSubject(subject),
      items: [...list].sort((a, b) => a.topicOrSection.localeCompare(b.topicOrSection) || a.scheduledDate.localeCompare(b.scheduledDate))
    }))
})

function selectItem(item: StudyItem) {
  activeKey.value = `item-${item.id}`
  emit('select', item.topicId != null ? { topicId: item.topicId, taskId: item.id } : { taskId: item.id })
}

function startRename(item: StudyItem) {
  editingId.value = item.id
  editTitle.value = item.topicOrSection
}

async function commitRename(item: StudyItem) {
  const title = editTitle.value.trim()
  if (!title || editBusy.value) return
  if (title === item.topicOrSection) {
    editingId.value = null
    return
  }
  editBusy.value = true
  const ok = item.topicId != null ? await updateTopic(item.topicId, { name: title }) : await updateItem(item, { topicOrSection: title })
  editBusy.value = false
  if (ok) editingId.value = null
}

async function confirmRemove(item: StudyItem) {
  if (!window.confirm(t('ui.confirmDeleteItem', { topic: item.topicOrSection }))) return
  if (editingId.value === item.id) editingId.value = null
  if (item.topicId != null) await deleteTopic(item.topicId)
  else await removeItem(item)
}
</script>

<template>
  <!-- Single-topic / single-task note view & editor (used in modals and detail panels) -->
  <section v-if="isSingleTarget" class="card space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <p v-if="targetTopic || targetTask" class="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          {{ targetTopic?.subject ?? targetTask?.subject }}
          <span v-if="targetTask"> · {{ formatDate(targetTask.scheduledDate) }}</span>
        </p>
        <h2 class="text-lg font-bold">{{ targetTopic?.name ?? targetTask?.topicOrSection ?? t('ui.book.open') }}</h2>
      </div>
      <button class="btn btn-soft !min-h-10 !px-3 text-xs" type="button" @click="editing = !editing">
        {{ editing ? t('ui.cancel') : t('ui.edit') }}
      </button>
    </div>

    <form v-if="editing" class="space-y-3" @submit.prevent="saveNote">
      <!-- Kid-friendly toolbar: Formula, Diagram, AI Study Notes -->
      <div class="flex flex-wrap items-center gap-2">
        <button
          class="btn !min-h-9 !px-3 text-xs"
          :class="helperMode === 'formula' ? 'btn-primary' : 'btn-soft'"
          type="button"
          :disabled="helperBusy"
          @click="openHelper('formula')"
        >
          ∑ {{ t('ui.book.addFormula') }}
        </button>
        <button
          class="btn !min-h-9 !px-3 text-xs"
          :class="helperMode === 'diagram' ? 'btn-primary' : 'btn-soft'"
          type="button"
          :disabled="helperBusy"
          @click="openHelper('diagram')"
        >
          ◇ {{ t('ui.book.addDiagram') }}
        </button>
        <button
          class="btn btn-soft !min-h-9 !px-3 text-xs"
          type="button"
          :disabled="helperBusy"
          @click="runHelper('summary')"
        >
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
            :value="htmlToPlain(block.html)"
            class="input min-h-32 text-sm"
            :placeholder="t('ui.book.canvasPlaceholder')"
            @input="updateTextBlock(block.id, ($event.target as HTMLTextAreaElement).value)"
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

      <div class="flex justify-end gap-2">
        <button class="btn btn-soft !min-h-10 text-xs" type="button" @click="loadEditorFromRaw(noteDraft); editing = false">{{ t('ui.cancel') }}</button>
        <button class="btn btn-primary !min-h-10 text-xs" type="submit" :disabled="savingNote">{{ t('ui.save') }}</button>
      </div>
    </form>

    <div v-else>
      <RichNoteView v-if="noteDraft.trim()" :content="noteDraft" />
      <p v-else class="py-4 text-center text-sm italic text-slate-400">{{ t('ui.book.clickToAddNotes') }}</p>
    </div>
  </section>

  <!-- Browser mode (/notes) -->
  <div v-else class="space-y-4">
    <div class="card space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn !min-h-10 !px-3 text-xs"
          :class="selectedSubject === '__all__' ? 'btn-primary' : 'btn-soft'"
          @click="selectedSubject = '__all__'"
        >
          {{ t('ui.notes.allSubjects') }}
        </button>
        <button
          v-for="s in subjects"
          :key="s"
          type="button"
          class="btn !min-h-10 !px-3 text-xs"
          :class="selectedSubject === s ? 'btn-primary' : 'btn-soft'"
          @click="selectedSubject = s"
        >
          {{ s }}
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-3">
        <input v-model="search" class="input flex-1" :placeholder="t('ui.notes.search')" />
        <label class="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
          <input v-model="onlyWithNotes" type="checkbox" class="size-4 accent-indigo-600" />
          {{ t('ui.notes.onlyWithNotes') }}
        </label>
        <button class="btn btn-primary !min-h-11 !px-4 text-sm" type="button" :aria-expanded="adding" @click="toggleAdd">+ {{ t('ui.notes.add') }}</button>
      </div>
      <form v-if="adding" class="flex flex-wrap gap-2" @submit.prevent="submitNewNote">
        <input v-model="newNote.subject" class="input min-w-0 flex-1" list="note-subjects" maxlength="64" :placeholder="t('ui.add.subject')" :aria-label="t('ui.add.subject')" />
        <datalist id="note-subjects"><option v-for="s in subjects" :key="s" :value="s" /></datalist>
        <input v-model="newNote.name" class="input min-w-0 flex-1" maxlength="200" :placeholder="t('ui.draft.topic')" :aria-label="t('ui.draft.topic')" />
        <textarea v-model="newNote.text" class="input min-h-32 w-full text-sm" :placeholder="t('ui.notes.writeHere')" :aria-label="t('ui.notes.writeHere')" />
        <button class="btn btn-primary !min-h-11 w-full" type="submit" :disabled="addBusy || !newNote.subject.trim() || !newNote.name.trim()">{{ t('ui.save') }}</button>
      </form>
    </div>

    <p v-if="grouped.length === 0 && visibleLooseTopics.length === 0" class="card py-8 text-center text-slate-500 dark:text-slate-400">
      {{ t('ui.notes.empty') }}
    </p>

    <section v-for="group in grouped" :key="group.subject" class="card space-y-3">
      <div class="flex items-center gap-2 border-b border-slate-200 pb-2 dark:border-slate-700">
        <span class="size-3.5 rounded-full" :style="{ backgroundColor: group.color }" />
        <h2 class="text-base font-bold">{{ group.subject }}</h2>
        <span class="text-xs text-slate-500 dark:text-slate-400">({{ group.items.length }})</span>
      </div>

      <div class="space-y-2">
        <article
          v-for="item in group.items"
          :key="item.id"
          class="space-y-1.5 rounded-2xl border-l-8 bg-slate-50 p-3 transition dark:bg-slate-900/50"
          :class="activeKey === `item-${item.id}` ? 'ring-2 ring-indigo-500' : ''"
          :style="{ borderLeftColor: group.color }"
        >
          <form v-if="editingId === item.id" class="flex flex-wrap items-center gap-2" @submit.prevent="commitRename(item)" @keydown.esc="editingId = null">
            <input v-model="editTitle" class="input min-w-0 flex-1" :aria-label="t('ui.draft.topic')" />
            <button class="btn btn-primary !min-h-9 !px-3 text-xs" type="submit" :disabled="editBusy || !editTitle.trim()">{{ t('ui.save') }}</button>
            <button class="btn btn-soft !min-h-9 !px-3 text-xs" type="button" @click="editingId = null">{{ t('ui.cancel') }}</button>
          </form>
          <div v-else class="flex flex-wrap items-center justify-between gap-2">
            <button class="min-w-0 flex-1 text-left" type="button" @click="selectItem(item)">
              <h3 class="truncate font-semibold hover:text-indigo-600 dark:hover:text-indigo-300">{{ item.topicOrSection }}</h3>
              <p class="text-xs text-slate-500 dark:text-slate-400">
                {{ t(`ui.kind.${item.kind}`) }} · {{ formatDate(item.scheduledDate) }}
                <span v-if="item.status === 'done'"> · ✓</span>
              </p>
            </button>
            <div class="flex items-center gap-1.5">
              <button class="btn btn-soft !min-h-9 !px-2.5 text-xs" type="button" :aria-label="t('ui.edit')" @click="startRename(item)">✎</button>
              <button class="btn btn-danger !min-h-9 !px-2.5 text-xs" type="button" :aria-label="t('ui.remove')" @click="confirmRemove(item)">✕</button>
            </div>
          </div>
          <button
            class="block w-full rounded-xl bg-white/80 px-3 py-1.5 text-left text-xs text-slate-600 hover:bg-white dark:bg-slate-800/70 dark:text-slate-300"
            type="button"
            @click="selectItem(item)"
          >
            {{ notePreviewText(itemNote(item)) || t('ui.book.clickToAddNotes') }}
          </button>
        </article>
      </div>
    </section>

    <section v-if="visibleLooseTopics.length" class="card space-y-2">
      <article
        v-for="tp in visibleLooseTopics"
        :key="tp.id"
        class="flex items-center gap-2 rounded-2xl border-l-8 bg-slate-50 p-3 dark:bg-slate-900/50"
        :class="activeKey === `topic-${tp.id}` ? 'ring-2 ring-indigo-500' : ''"
        :style="{ borderLeftColor: colorForSubject(tp.subject) }"
      >
        <button class="min-w-0 flex-1 text-left" type="button" @click="selectTopic(tp)">
          <h3 class="truncate font-semibold">{{ tp.name }}</h3>
          <p class="truncate text-xs text-slate-500 dark:text-slate-400">{{ tp.subject }} · {{ notePreviewText(tp.studyNote) }}</p>
        </button>
        <button class="btn btn-danger !min-h-9 !px-2.5 text-xs" type="button" :aria-label="t('ui.remove')" @click="confirmRemoveTopic(tp)">✕</button>
      </article>
    </section>
  </div>
</template>
