import type { AgentSkill } from './types'

/** How to summarise all topics of an exam. The app writes the revision note with these rules too (../notes/writer.ts). */
export const SUMMARY_RULES = [
  'Use only what is in the student\'s own notes. Never add a fact, example or formula that is not there, also when a topic looks incomplete.',
  'One part per topic, in the order given, with the topic name as heading and the 3-5 facts they must know. Shorter than the notes themselves.',
  'Copy every important formula exactly as it is in the notes. Never change, simplify or complete one.',
  'At most one diagram for the whole summary, and only when it shows how things hang together.',
  'End with a part "Test yourself" ("Test jezelf" in Dutch): 3-5 short questions that the notes answer, without the answers.'
] as const

export const revisionSummary: AgentSkill = {
  id: 'revision-summary',
  summary: 'One summary of a whole test from their own notes: the revision note, or "summarise everything for my Biology test".',
  guidance: [
    'The app writes this summary itself, in the note of the revision task (kind revision) of the exam. It is made or updated when that note opens. So when they want a summary of a whole test: find the revision task with get_exams (exam_id), open it with show_screen (open "task", its task_id) and say in one sentence that the summary appears there. Do not write it in the chat as well.',
    'Topics without notes do not stop the summary: it is made from the notes that are there. Say which topics have no notes yet and so are not in it.',
    'Only when the exam has no revision task, or they ask for it in the chat, write it yourself. Read the notes of the subject first and follow these rules:',
    ...SUMMARY_RULES
  ]
}
