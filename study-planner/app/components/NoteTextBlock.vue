<script setup lang="ts">
// One rich-text box of a note (bold, italic, underline, marker). The HTML is written into the box only when it
// changes from outside (loading, splitting at the cursor), never while typing, so the cursor never jumps.
const props = defineProps<{ html: string; blockId: string; page?: boolean; placeholder?: string }>()
const emit = defineEmits<{ update: [html: string] }>()

const el = ref<HTMLElement | null>(null)
let shown = ''

function show(html: string) {
  if (!el.value) return
  el.value.innerHTML = html
  shown = html
}

onMounted(() => show(props.html))
watch(
  () => props.html,
  (html) => {
    if (html !== shown) show(html)
  }
)

function onInput() {
  if (!el.value) return
  shown = el.value.innerHTML
  emit('update', shown)
}

/** Pasted text comes in as plain text: no fonts, colours or links from websites. */
function onPaste(e: ClipboardEvent) {
  e.preventDefault()
  document.execCommand('insertText', false, e.clipboardData?.getData('text/plain') ?? '')
}
</script>

<template>
  <div
    ref="el"
    contenteditable="true"
    role="textbox"
    aria-multiline="true"
    :data-block-id="blockId"
    :data-placeholder="placeholder"
    class="note-page note-editable block w-full break-words"
    :class="{ '!min-h-[3.25rem]': !page }"
    @input="onInput"
    @paste="onPaste"
  />
</template>
