import { MAX_FIELD_LABEL, MAX_FIELD_VALUE, MAX_UI_FIELDS, MAX_UI_WIDGETS, type UiContext, type UiField, type UiPage, type UiRefs, type UiWidget } from '#shared/utils/ui-context'

/**
 * Reads what the student has on screen from the page itself. Widgets say who they are with `v-bind="uiWidget(...)"`,
 * rows inside them with `v-bind="uiRefs(...)"`. Nothing to register or clean up: what is not on the page is not sent.
 */

type LooseRefs = { [K in keyof UiRefs]: UiRefs[K] | null | '' }

/** Ids of what this element is about. Inner elements add to, or replace, the ids of the elements around them. */
export function uiRefs(refs: LooseRefs) {
  const set = Object.fromEntries(Object.entries(refs).filter(([, v]) => v != null && v !== ''))
  return { 'data-ui-refs': JSON.stringify(set) }
}

export function uiWidget(name: UiWidget, refs: LooseRefs = {}) {
  return { 'data-ui-widget': name, ...uiRefs(refs) }
}

const FIELD = 'input, textarea, select, [contenteditable="true"]'
const FORM = 'form, [data-ui-form]'
/** Never read: PINs, and inputs that hold no text of their own. */
const SKIPPED_TYPES = ['password', 'hidden', 'file', 'radio', 'submit', 'button']

// By the time a question is sent, the focus is in the chat box: so remember what was touched before that.
// Each holds the element and everything around it, so a form is still found when the tapped button is gone.
let touched: Element[] = []
let lastField: Element[] = []

function remember(e: Event) {
  const path = e.composedPath().filter((n): n is Element => n instanceof Element)
  if (path.some((el) => el.hasAttribute('data-ui-ignore'))) return
  // Closing the notebook or using the menu is not "working on" anything.
  if (!path.some((el) => el.hasAttribute('data-ui-widget'))) return
  touched = path
  if (path[0]!.closest(FIELD)) lastField = path
}

export function trackUiFocus(): () => void {
  document.addEventListener('focusin', remember, true)
  document.addEventListener('pointerdown', remember, true)
  return () => {
    document.removeEventListener('focusin', remember, true)
    document.removeEventListener('pointerdown', remember, true)
    touched = []
    lastField = []
  }
}

const isShown = (el: Element) => el.isConnected && el.getClientRects().length > 0

function ownRefs(el: Element): UiRefs {
  return JSON.parse(el.getAttribute('data-ui-refs') || '{}') as UiRefs
}

/** Ids from this element up to its widget. */
function refsAround(el: Element): UiRefs {
  const own = ownRefs(el)
  const parent = el.hasAttribute('data-ui-widget') ? null : el.parentElement
  return parent ? { ...refsAround(parent), ...own } : own
}

const widgetOf = (el: Element) => (el.closest('[data-ui-widget]')?.getAttribute('data-ui-widget') ?? undefined) as UiWidget | undefined

function labelOf(el: Element): string {
  const label = el.closest('label')
  // Only the label's own words: a select or datalist inside it has text too.
  const words = label && [...label.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join(' ')
  const text = el.getAttribute('aria-label') || words?.trim() || el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || ''
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_FIELD_LABEL)
}

function valueOf(el: Element): string {
  if (el instanceof HTMLInputElement) return el.type === 'checkbox' ? (el.checked ? 'on' : 'off') : el.value
  if (el instanceof HTMLTextAreaElement) return el.value
  if (el instanceof HTMLSelectElement) return el.selectedOptions[0]?.text ?? ''
  return (el as HTMLElement).innerText
}

const isReadable = (el: Element) => isShown(el) && !(el instanceof HTMLInputElement && SKIPPED_TYPES.includes(el.type))

function readForm(): UiContext['form'] {
  const el = lastField.find((x) => x.isConnected)
  if (!el || !isShown(el)) return undefined
  const form = el.closest(FORM)
  if (form?.getAttribute('data-ui-saved') === 'true') return undefined
  const all = form ? [...form.querySelectorAll(FIELD)] : el.matches(FIELD) ? [el] : []
  const fields: UiField[] = all.filter(isReadable).slice(0, MAX_UI_FIELDS).map((f) => ({
    label: labelOf(f),
    value: valueOf(f).trim().slice(0, MAX_FIELD_VALUE),
    ...(f === lastField[0] || f.contains(lastField[0]!) ? { focused: true } : {})
  }))
  if (!fields.some((f) => f.value)) return undefined
  return { widget: widgetOf(el), refs: refsAround(form ?? el), fields }
}

/** What the student has in front of them right now; undefined on pages without Levi. */
export function readUiContext(path: string): UiContext | undefined {
  const page = ({ '/': 'home', '/calendar': 'calendar', '/exams': 'exams', '/notes': 'notes', '/profile': 'profile' } as Record<string, UiPage>)[path.replace(/(.)\/$/, '$1')]
  if (!page) return undefined
  const widgets = [...document.querySelectorAll('[data-ui-widget]')]
    .filter((el) => isShown(el) && !el.closest('[data-ui-ignore]'))
    .slice(0, MAX_UI_WIDGETS)
    .map((el) => ({ name: el.getAttribute('data-ui-widget') as UiWidget, refs: ownRefs(el) }))
  const at = touched.find((x) => x.isConnected)
  const widget = at && isShown(at) ? widgetOf(at) : undefined
  const form = readForm()
  return {
    page,
    widgets,
    ...(at && widget ? { focus: { widget, refs: refsAround(at) } } : {}),
    ...(form ? { form } : {})
  }
}
