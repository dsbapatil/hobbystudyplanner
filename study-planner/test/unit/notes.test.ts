import { describe, expect, it } from 'vitest'
import { insertNoteBlock, noteBlocksFromAi, parseNoteBlocks, sanitizeNoteHtml, serializeNoteBlocks, withTextAround, type NoteBlock } from '../../shared/utils/notes'

const text = (id: string, html: string): NoteBlock => ({ id, type: 'text', html })
const formula: NoteBlock = { id: 'f', type: 'formula', latex: 'a^2+b^2=c^2' }
/** The note as the student sees it: text boxes as their HTML, other blocks by type. */
const shape = (blocks: NoteBlock[]) => blocks.map((b) => (b.type === 'text' ? b.html : `[${b.type}]`))

describe('rich text in a note', () => {
  it('keeps bold, italic, underline and a known marker colour, nothing else', () => {
    const html = '<b>a</b> <i>b</i> <u>c</u> <mark class="hl-green" style="color:red" onclick="x()">d</mark> <mark class="hl-black">e</mark> <span style="color:red">f</span>'
    expect(sanitizeNoteHtml(html)).toBe('<b>a</b> <i>b</i> <u>c</u> <mark class="hl-green">d</mark> <mark>e</mark> <span>f</span>')
  })

  it('a saved note keeps its formatting', () => {
    const saved = serializeNoteBlocks([text('t', 'Cells have a <b>nucleus</b> and <mark class="hl-yellow">DNA</mark>')])
    expect(shape(parseNoteBlocks(saved))).toEqual(['Cells have a <b>nucleus</b> and <mark class="hl-yellow">DNA</mark>'])
  })
})

describe('inserting a formula or diagram into a note', () => {
  it('goes where the cursor is, between the text before and after it, formatting kept', () => {
    const at = { id: 't', before: '<b>Pythagoras</b>', after: 'In a right triangle' }
    expect(shape(insertNoteBlock([text('t', '<b>Pythagoras</b><br>In a right triangle')], formula, at))).toEqual(['<b>Pythagoras</b>', '[formula]', 'In a right triangle'])
  })

  it('goes at the end without a cursor, and the text stays', () => {
    expect(shape(insertNoteBlock([text('t', 'Pythagoras')], formula))).toEqual(['Pythagoras', '[formula]', ''])
  })

  it('keeps a place to type before and after a note that is only a formula', () => {
    const saved = serializeNoteBlocks(insertNoteBlock([text('t', '')], formula))
    expect(shape(withTextAround(parseNoteBlocks(saved)))).toEqual(['', '[formula]', ''])
  })

  it('removing a formula joins the text around it again', () => {
    const blocks = withTextAround([text('a', 'line <i>1</i>'), formula, text('b', 'line 2')])
    expect(shape(withTextAround(blocks.filter((b) => b.id !== 'f')))).toEqual(['line <i>1</i><br>line 2'])
    expect(shape(withTextAround([text('a', 'Intro'), text('b', '')]))).toEqual(['Intro'])
  })

  it('puts several blocks written by the AI at the cursor in one go', () => {
    const written = [text('w1', '<h3>Osmosis</h3>'), formula]
    const at = { id: 't', before: 'Before', after: 'After' }
    expect(shape(insertNoteBlock([text('t', 'BeforeAfter')], written, at))).toEqual(['Before<br><h3>Osmosis</h3>', '[formula]', 'After'])
  })
})

describe('notes written by the AI', () => {
  it('keeps text, formulas and diagrams, made safe, and drops anything else', () => {
    const blocks = noteBlocksFromAi([
      { type: 'text', html: '<h3>Cells</h3><ul><li><b>Nucleus</b></li></ul><script>x()</script>' },
      { type: 'formula', latex: '$$E = mc^2$$', label: 'Energy' },
      { type: 'diagram', mermaid: '```mermaid\ngraph TD\n  A --> B\n```' },
      { type: 'image', url: 'x' },
      { type: 'text', html: '<p> </p>' }
    ])
    expect(blocks.map(({ id: _id, ...b }) => b)).toEqual([
      { type: 'text', html: '<h3>Cells</h3><ul><li><b>Nucleus</b></li></ul>' },
      { type: 'formula', latex: 'E = mc^2', label: 'Energy' },
      { type: 'diagram', code: 'graph TD\n  A --> B', label: '' }
    ])
  })
})
