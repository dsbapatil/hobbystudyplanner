import { z } from 'zod'
import { insertNoteBlock, MAX_NOTE_CHARS, noteBlocksFromAi, noteOf, parseNoteBlocks, serializeNoteBlocks } from '../../../shared/utils/notes'
import { BLOCK_FIELDS } from '../notes/style'
import { defineTool, fail } from './define'

export const draftNote = defineTool({
  name: 'draft_note',
  kind: 'propose',
  description:
    'Put text, formulas or a diagram in the student\'s note as a draft. The app opens that note after your reply with the new part added at their cursor or at the end. Nothing is saved: the student reads it and presses Save, or Undo. Only for adding; what is already in the note always stays.',
  schema: z.object({
    task_id: z.number().int().positive().optional().describe('Task whose note it goes in (or give topic_id)'),
    topic_id: z.number().int().positive().optional().describe('Topic whose note it goes in'),
    blocks: z
      .array(
        z.object({
          type: z.enum(['text', 'formula', 'diagram']),
          html: z.string().max(6000).optional().describe(BLOCK_FIELDS.html),
          latex: z.string().max(1000).optional().describe(BLOCK_FIELDS.latex),
          mermaid: z.string().max(3000).optional().describe(BLOCK_FIELDS.mermaid),
          label: z.string().max(80).optional().describe(BLOCK_FIELDS.label)
        })
      )
      .min(1)
      .max(12)
      .describe('Only the new part, top to bottom')
  }),
  run: ({ task_id, topic_id, blocks: raw }, { snapshot }) => {
    const task = task_id != null ? snapshot.items.find((i) => i.id === task_id) : undefined
    const topic = task ? undefined : (snapshot.topics ?? []).find((t) => t.id === topic_id)
    if (!task && !topic) return fail('not_found', 'No such task or topic. Look up the id with get_topic_notes, get_exams or get_agenda.')
    const blocks = noteBlocksFromAi(raw)
    if (!blocks.length) return fail('empty_note', 'No usable block: text needs html, a formula needs latex, a diagram needs mermaid.')
    const now = task ? noteOf(task, snapshot.topics) : topic!.studyNote
    if (serializeNoteBlocks(insertNoteBlock(parseNoteBlocks(now), blocks)).length > MAX_NOTE_CHARS) return fail('note_too_long', 'The note would get too long. Suggest a shorter addition.')
    return {
      result: { ok: true, opens_after_reply: task ? `task #${task.id} "${task.topicOrSection}"` : `topic #${topic!.id} "${topic!.name}"`, saved: false, tell_the_student: 'There is a draft in their note; they press Save to keep it or Undo to remove it. Do not repeat the text.' },
      noteDraft: { ...(task ? { taskId: task.id } : { topicId: topic!.id }), blocks }
    }
  }
})
