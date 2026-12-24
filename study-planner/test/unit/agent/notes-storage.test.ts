import { describe, expect, it } from 'vitest'
import type { ProposedChange, StudentProfile } from '../../../shared/types/planner'
import { executeTool } from '../../../server/agent/tools'
import { planChange, planChanges } from '../../../shared/utils/changes'
import { appendToNote, MAX_NOTE_CHARS, noteOf, noteToText, parseNoteBlocks, topicsWithOnlyANote, withOwnRevisionNotes } from '../../../shared/utils/notes'
import { exam, item, snap } from '../helpers'

const profile: StudentProfile = { name: 'Sam', schoolYear: '3 havo', locale: 'en', subjects: ['Maths'], notes: '' }
const NOTE = JSON.stringify({ v: 1, blocks: [
  { id: 'a', type: 'text', html: '<h3>Triangles</h3><ul><li>long side &amp; short</li><li>right angle</li></ul>' },
  { id: 'b', type: 'formula', latex: 'a^2+b^2=c^2', label: 'Pythagoras' },
  { id: 'c', type: 'diagram', code: 'graph TD\n A-->B', label: 'Steps' }
] })
const topics = [{ id: 5, subject: 'Maths', name: 'Pythagoras', studyNote: NOTE }]
const linked = () => snap({ topics, exams: [exam()], items: [item({ id: 1, kind: 'exam_prep', examId: 1, topicId: 5, topicOrSection: 'Pythagoras' })] })
const addNote = (itemId: number, text: string): ProposedChange => ({ op: 'update_item', summary: 's', itemId, patch: { addNote: text } })

describe('where a note lives', () => {
  it('tasks of one topic share its note; every revision task has its own', () => {
    const shared = [{ id: 9, subject: 'Maths', name: 'Revise all topics', studyNote: 'old shared' }]
    expect(noteOf(item({ kind: 'exam_prep', topicId: 5, notes: 'hidden' }), topics)).toBe(NOTE)
    // Still linked (old rows): the note the student saw so far. After that each has its own.
    const old = [item({ kind: 'revision', topicId: 9, notes: 'hidden' }), item({ kind: 'revision', topicId: 9, notes: '' }), item({ kind: 'revision', topicId: null, notes: 'exam 3' })]
    const own = withOwnRevisionNotes(old, shared)
    expect(own.map((i) => [i.topicId, i.notes])).toEqual([[null, 'old shared'], [null, 'old shared'], [null, 'exam 3']])
  })

  it('the old shared revision note is no extra entry; a topic whose tasks are gone is', () => {
    const items = [item({ kind: 'revision', topicOrSection: 'Revise all topics' })]
    const all = [{ id: 9, subject: 'Maths', name: 'Revise all topics', studyNote: 'old' }, { id: 5, subject: 'Maths', name: 'Pythagoras', studyNote: 'x' }]
    expect(topicsWithOnlyANote(items, all).map((t) => t.id)).toEqual([5])
  })
})

describe('adding to a note', () => {
  it('keeps formulas and diagrams, and goes to the topic the student sees', () => {
    const r = planChange(addNote(1, 'x < 3\nnew line'), linked())
    if (!r.ok || r.step.kind !== 'update_item') throw new Error('not planned')
    expect(r.step.topicNote?.topicId).toBe(5)
    const blocks = parseNoteBlocks(r.step.topicNote!.note)
    expect(blocks.map((b) => b.type)).toEqual(['text', 'formula', 'diagram', 'text'])
    expect(blocks[3]).toMatchObject({ html: 'x &lt; 3<br>new line' })
  })

  it('text added by Levi does not come back after the student clears the note', () => {
    for (const change of [addNote(1, 'extra'), { op: 'add_item', summary: 's', item: { date: '2026-12-15', subject: 'Maths', kind: 'exam_prep', topicOrSection: 'Pythagoras', examId: 1, notes: 'extra' } } as ProposedChange]) {
      const r = planChange(change, linked())
      if (!r.ok || (r.step.kind !== 'update_item' && r.step.kind !== 'insert_item')) throw new Error('not planned')
      expect(r.step.topicNote!.note).toContain('extra')
      expect(r.step.item.notes).toBe('')
    }
  })

  it('two additions in one request both stay', () => {
    const r = planChanges([addNote(1, 'one'), addNote(1, 'two')], linked())
    if (!r.ok) throw new Error(r.error)
    expect(noteToText(r.snapshot.topics![0]!.studyNote)).toMatch(/one\n?.*two/s)
  })

  it('a revision task keeps the addition on itself', () => {
    const s = snap({ exams: [exam()], items: [item({ id: 2, kind: 'revision', examId: 1, topicOrSection: 'Revise all topics', notes: 'mine' })] })
    const r = planChange(addNote(2, 'more'), s)
    if (!r.ok || r.step.kind !== 'update_item') throw new Error('not planned')
    expect(r.step.topicNote).toBeUndefined()
    expect(noteToText(r.step.item.notes)).toBe('mine\nmore')
  })

  it('a new task on a topic that already has a note adds to that note', () => {
    const r = planChange({ op: 'add_item', summary: 's', item: { date: '2026-12-15', subject: 'maths', kind: 'exam_prep', topicOrSection: 'pythagoras', examId: 1, notes: 'extra' } }, linked())
    if (!r.ok || r.step.kind !== 'insert_item') throw new Error('not planned')
    expect(r.step.topicNote?.topicId).toBe(5)
    expect(noteToText(r.step.topicNote!.note)).toContain('extra')
  })

  it('says so when the note gets too long', () => {
    const s = snap({ items: [item({ id: 3, notes: 'x'.repeat(MAX_NOTE_CHARS) })] })
    expect(planChange(addNote(3, 'more'), s)).toEqual({ ok: false, error: 'note_too_long' })
  })

  it('adding to an empty note gives just the text', () => {
    expect(noteToText(appendToNote('', 'hello'))).toBe('hello')
  })
})

describe('Levi and notes', () => {
  const run = (name: string, args: unknown) => executeTool(name, args, { snapshot: linked(), profile, studentSaid: 'add this to my note' })

  it('reads the whole note as text, not as stored JSON', () => {
    const r: any = run('get_topic_notes', { task_id: 1 }).result
    expect(r.notes).toBe('Triangles\n- long side & short\n- right angle\n[formula "Pythagoras"] a^2+b^2=c^2\n[diagram "Steps"]\ngraph TD\n A-->B')
    expect(JSON.stringify(run('get_agenda', {}).result)).not.toContain('blocks')
  })

  it('a search returns whole notes when it finds few, previews when it finds many', () => {
    const long = `${'word '.repeat(100)}THE END`
    const search = (n: number): any => {
      const names = Array.from({ length: n }, (_, i) => `Topic ${i}`)
      const snapshot = snap({ topics: names.map((name, i) => ({ id: i + 1, subject: 'Maths', name, studyNote: `${name} ${long}` })) })
      return executeTool('get_topic_notes', { subject: 'Maths' }, { snapshot, profile }).result
    }
    expect(search(2).items[1].notes).toContain('THE END')
    const many = search(4)
    expect(many.items[0].notes_preview).toHaveLength(160)
    expect(many.note).toContain('topic_id')
  })

  it('propose adds to the note and never replaces it', () => {
    const r = run('propose', { changes: [{ op: 'update_item', item_id: 1, notes: 'extra fact' }] })
    expect(r.ok).toBe(true)
    expect(r.proposal!.proposedChanges).toEqual([expect.objectContaining({ patch: { addNote: 'extra fact' }, summary: expect.stringContaining('add to the note') })])
  })
})
