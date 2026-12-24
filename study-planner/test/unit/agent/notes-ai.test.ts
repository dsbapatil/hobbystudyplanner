import { describe, expect, it } from 'vitest'
import { claimsNoteSaved } from '../../../server/agent/claims'
import { runLevi } from '../../../server/agent/levi'
import { answerNoteRequest, keepToSources, writeRevisionSummary } from '../../../server/agent/notes/writer'
import { appendToNote, MAX_NOTE_CHARS, MAX_SUMMARY_CHARS, notePreviewText, noteSummary, noteToText, noteTooLong, parseNoteBlocks, revisionSources, serializeNoteBlocks, withSummary, type NoteBlock } from '../../../shared/utils/notes'
import { exam, item, snap } from '../helpers'
import { mockLlm, textTurn, toolTurn } from './mock-llm'

const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Maths'], notes: '' }
const text = (html: string): NoteBlock => ({ id: 't', type: 'text', html })
const formula = (latex: string): NoteBlock => ({ id: 'f', type: 'formula', latex })
const note = (...blocks: NoteBlock[]) => serializeNoteBlocks(blocks)
const summary = { from: 'x', blocks: [text('<p>AI part</p>')] }

const season = (pythagoras = note(text('<p>right angle</p>'), formula('a^2 + b^2 = c^2'))) =>
  snap({
    exams: [exam()],
    topics: [{ id: 5, subject: 'Maths', name: 'Pythagoras', studyNote: pythagoras }],
    items: [
      item({ id: 1, kind: 'exam_prep', examId: 1, topicId: 5, topicOrSection: 'Pythagoras' }),
      item({ id: 2, kind: 'exam_prep', examId: 1, topicOrSection: 'Fractions' }),
      item({ id: 3, kind: 'revision', examId: 1, topicOrSection: 'Revise all topics', notes: note(text('mine')) }),
      item({ id: 4, kind: 'exam_prep', examId: 2, topicOrSection: 'Other exam', notes: 'other' })
    ]
  })

describe('the AI part of a revision note', () => {
  it('is kept apart: an update replaces it and leaves the student\'s own text alone', () => {
    const once = withSummary(note(text('mine')), summary)
    const twice = withSummary(once, { from: 'y', blocks: [text('<p>new part</p>')] })
    expect(parseNoteBlocks(twice)).toMatchObject([{ html: 'mine' }])
    expect(noteSummary(twice)).toMatchObject({ from: 'y', blocks: [{ html: '<p>new part</p>' }] })
    expect(noteToText(twice)).toMatch(/mine[\s\S]*summary[\s\S]*new part/)
    expect(noteToText(twice)).not.toContain('AI part')
  })

  it('survives a plain text note, an empty note and text added by Levi', () => {
    expect(parseNoteBlocks(withSummary('old plain', summary))).toMatchObject([{ html: 'old plain' }])
    const empty = withSummary('', summary)
    expect(parseNoteBlocks(empty)).toMatchObject([{ type: 'text', html: '' }])
    expect(notePreviewText(empty)).toBe('AI part')
    expect(noteSummary(appendToNote(empty, 'extra'))?.from).toBe('x')
    expect(noteSummary('plain')).toBeNull()
  })

  it('does not count towards the limit of the student', () => {
    const own = note(text('a'.repeat(MAX_NOTE_CHARS - 200)))
    expect(noteTooLong(withSummary(own, { from: 'x', blocks: [text('b'.repeat(5000))] }))).toBe(false)
    expect(noteTooLong(note(text('a'.repeat(MAX_NOTE_CHARS + 1))))).toBe(true)
  })

  it('is out of date only when a topic note of that exam changes', () => {
    const s = season()
    const src = revisionSources(s.items[2]!, s)
    expect(src.topics.map((t) => t.name)).toEqual(['Pythagoras'])
    expect(src.missing).toEqual(['Fractions'])
    const moved = { ...s, items: s.items.map((i) => (i.id === 1 ? { ...i, scheduledDate: '2026-12-20' } : i.id === 3 ? { ...i, notes: 'edited' } : i)) }
    expect(revisionSources(moved.items[2]!, moved).from).toBe(src.from)
    const edited = season(note(text('changed')))
    expect(revisionSources(edited.items[2]!, edited).from).not.toBe(src.from)
  })

  it('takes one model call, keeps only formulas from the notes and one diagram', async () => {
    const s = season()
    const src = revisionSources(s.items[2]!, s)
    const answer = { blocks: [
      { type: 'text', html: '<h3>Pythagoras</h3>' },
      { type: 'formula', latex: 'a^2+b^2=c^2' },
      { type: 'formula', latex: 'E = mc^2' },
      { type: 'diagram', mermaid: 'graph TD\nA-->B' },
      { type: 'diagram', mermaid: 'graph TD\nC-->D' }
    ] }
    const { client, requests } = mockLlm([textTurn(JSON.stringify(answer))])
    const out = await writeRevisionSummary(client, src, 'Maths', 'nl')
    expect(out?.from).toBe(src.from)
    expect(out?.blocks.map((b) => b.type)).toEqual(['text', 'formula', 'diagram'])
    expect(requests).toHaveLength(1)
    const prompt = JSON.stringify(requests[0]!.contents)
    expect(prompt).toContain('right angle')
    expect(prompt).toContain('Dutch')
    expect(prompt).not.toContain('Other exam')
  })

  it('makes no call without notes, and never outgrows its room', async () => {
    const { client, requests } = mockLlm([])
    expect(await writeRevisionSummary(client, { topics: [], missing: ['x'], from: '' }, 'Maths', 'en')).toBeNull()
    expect(requests).toHaveLength(0)
    const long = Array.from({ length: 20 }, () => text(`<p>${'x'.repeat(1000)}</p>`))
    expect(JSON.stringify(keepToSources(long, { topics: [], missing: [], from: '' })).length).toBeLessThan(MAX_SUMMARY_CHARS)
  })
})

describe('note buttons', () => {
  it('tidy up puts back a formula the model left out; an empty answer is no answer', async () => {
    const req = { mode: 'rewrite' as const, prompt: '', note: note(text('x'), formula('v=s/t')), locale: 'en' as const }
    const ok = await answerNoteRequest(mockLlm([textTurn(JSON.stringify({ label: 'L', blocks: [{ type: 'text', html: '<p>x</p>' }] }))]).client, req)
    expect(ok?.blocks?.map((b) => b.type)).toEqual(['text', 'formula'])
    expect(await answerNoteRequest(mockLlm([textTurn('{"label":"L"}')]).client, req)).toBeNull()
  })
})

describe('draft_note', () => {
  const call = (args: unknown, ...after: string[]) => {
    const m = mockLlm([toolTurn({ name: 'draft_note', args }), ...after.map(textTurn)])
    return runLevi({ message: 'add it', snapshot: season(), profile: profile, client: m.client, uiContext: { page: 'notes', widgets: [] } }).then((r) => ({ r, ...m }))
  }
  const blocks = [{ type: 'text', html: '<p onclick="x">hi</p><script>bad()</script>' }]

  it('hands the client a safe draft and no plan change', async () => {
    const { r } = await call({ task_id: 1, blocks }, "Here's a draft, press Save to keep it.")
    expect(r.noteDraft).toMatchObject({ taskId: 1, blocks: [{ type: 'text', html: '<p>hi</p>' }] })
    expect(r.proposedChanges).toBeUndefined()
    expect(r.reply.replyText).toContain('press Save')
  })

  it('a reply that says it is saved is replaced without another paid call', async () => {
    const { r, requests } = await call({ topic_id: 5, blocks }, "I've added it to your note. Tap Save when you're ready!")
    expect(requests).toHaveLength(2)
    expect(r.reply.replyText).toContain('draft')
    expect(claimsNoteSaved('I put a draft in your note, press Save.')).toBe(false)
  })

  it('refuses an unknown note, empty blocks and a note that gets too long', async () => {
    const bad = [{ task_id: 99, blocks }, { task_id: 1, blocks: [{ type: 'formula' }] }]
    for (const args of bad) expect((await call(args, 'Which note?')).r.noteDraft).toBeUndefined()
    const full = snap({ items: [item({ id: 1, notes: 'a'.repeat(MAX_NOTE_CHARS - 150) })] })
    const m = mockLlm([toolTurn({ name: 'draft_note', args: { task_id: 1, blocks: [{ type: 'text', html: 'b'.repeat(500) }] } }), textTurn('Too long.')])
    const r = await runLevi({ message: 'x', snapshot: full, profile: profile, client: m.client, uiContext: { page: 'notes', widgets: [] } })
    expect(r.noteDraft).toBeUndefined()
  })
})
