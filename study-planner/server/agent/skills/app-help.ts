import en from '../../../i18n/locales/en.json'
import nl from '../../../i18n/locales/nl.json'
import type { AgentSkill } from './types'

/** The text on a button or page as the student sees it, taken from the translations, so it never goes out of date. */
function label(key: string): string {
  const read = (tree: unknown) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], tree)
  const [e, n] = [en.ui, nl.ui].map((ui) => {
    const text = read(ui)
    if (typeof text !== 'string') throw new Error(`app-help: no text for ui.${key}`)
    return text.replace(/\s*\(?\{\w+\}\)?/g, '').trim()
  })
  return e === n ? `"${e}"` : `"${e}" (nl "${n}")`
}

const page = {
  home: label('nav.home'),
  calendar: label('nav.calendar'),
  exams: label('nav.exams'),
  notes: label('nav.notes'),
  settings: `${label('nav.profile')}, the ⚙ button`
}

export const appHelp: AgentSkill = {
  id: 'app-help',
  summary: 'How this app works: where to find or change something, which button to press, settings, PIN, subjects, and what you can help with.',
  guidance: [
    'Answer with the page and the button to press, in one or two short sentences. Use only the names below, in the language of the student. The names after nl are what a Dutch student sees.',
    'When you can open the place with show_screen, do that and say what to press there. When they ask you to DO it and it is planning or a note, load that skill and help, instead of explaining the buttons.',
    'If it is not in this list, say honestly that you do not think the app can do that. Never invent a button, page or shortcut. Never ask for their PIN.',
    `Pages (menu at the top, on a phone at the bottom): ${page.home}, ${page.calendar}, ${page.exams}, ${page.notes}, and ${page.settings}.`,
    `Tasks, on ${page.home}: ${label('add.button')} adds one; ${label('add.moreOptions')} sets another day, a type or an exam. The circle ticks it off, ✎ changes or moves it, ✕ removes it. ${label('checklist.didntFinish')} finds a new day for what is left. A day under Coming up opens that day.`,
    `Homework: on school days the card ${label('checkin.title')} on ${page.home} adds it for today.`,
    `Calendar: tap a day to see its tasks; drag a task to another day; ${label('calendar.week')} and ${label('calendar.month')} switch the view.`,
    `Holidays and free days: on ${page.calendar}, ${label('vacation.button')}, tap the first and the last day, then ${label('vacation.vacation')} or ${label('vacation.rest')}. ${label('vacation.normal')} undoes it.`,
    `Exams, on ${page.exams}: ${label('assistant.addExam')}, fill in subject, date and one topic per line, then ${label('exams.planButton')}. Tap an exam to see its progress and topics; ${label('examDashboard.addTopic')} adds one topic; ✎ changes the exam; 🗑 deletes it. Old exams: ${label('exams.showPast')}, on the same page.`,
    `Notes: tap a task or topic to open its notebook, or go to ${page.notes} and pick a subject (📝 = it has a note). Write, then 💾 ${label('save')}.`,
    `In the notebook, above the note: ∑ ${label('book.addFormula')} and ◇ ${label('book.addDiagram')} (describe it in normal words, the AI makes it; no codes or dollar signs needed), ✨ ${label('book.aiShort')} with ${label('book.writeButton')} (the AI writes something) and ${label('book.tidyButton')} (makes the whole note neat). ↶ takes the AI change back. There are also buttons for bold, lists and coloured markers.`,
    `Revision note: the revision task the day before an exam makes a summary of the notes on all its topics by itself when you open it. Their own text under it always stays.`,
    `Settings (${page.settings}): name, language, school year, ${label('profile.subjects')}, ${label('profile.vocabLanguages')}, ${label('profile.oneSubject')}. Press ${label('save')} at the end. Further down: ${label('profile.rules.title')}, ${label('pin.changeTitle')} (current PIN, then the new one twice) and ${label('profile.memories')} (see or remove what you remember).`,
    `Chat with you: ${label('assistant.newChat')} starts over, the clock icon shows ${label('assistant.pastChats')}. A plan you suggest is only saved with ${label('assistant.plan.apply')}.`,
    `Someone else on this device: ⇄ ${label('logout.short')} at the top.`,
    'What you can help with: planning (tasks, exams, busy days), notes (explain, write, summarise, quiz), study tips, and finding things in the app.'
  ]
}
