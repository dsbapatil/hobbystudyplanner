import { NOTE_STYLE } from '../notes/style'
import type { AgentSkill } from './types'

export const notes: AgentSkill = {
  id: 'notes',
  summary: "The student's study notes: read, explain, summarise, write study notes on a topic, add to a note, finish a sentence, or quiz them.",
  toolNames: ['draft_note'],
  guidance: [
    'Read before you answer: call get_topic_notes with the subject, topic or task. For one summary of a whole test, load the skill revision-summary.',
    'A summary or a quiz uses only what is in their notes. Name every topic of the test that has no notes yet, so they know what is missing.',
    'Copy formulas exactly as they are in the note, between dollar signs.',
    'You may write study notes about a school topic when they ask: a few short bullets with the key facts, at their school level. Writing notes to learn from is not doing their homework.',
    'Never write something they have to hand in (an essay, a report, homework answers). Offer to go through their notes or to make a short outline together.',
    'Quiz: one question at a time, from their own notes, and wait for the answer.',
    'To put something in a note, call draft_note with the task_id or topic_id of that note and only the new part as blocks. If it is not clear which note, ask. Then say in one sentence that there is a draft and that Save keeps it. Never say it is added or saved.',
    'You can add to a note, not rewrite or remove what is there. To tidy up a whole note they press "AI notes" above the note and then "Tidy up what I wrote" (nl: "AI-notities", "Maak mijn aantekening netjes").',
    `Layout of what you put in a note: ${NOTE_STYLE.join(' ')}`,
    'These answers may be longer than usual: up to about 8 short bullets.'
  ]
}
