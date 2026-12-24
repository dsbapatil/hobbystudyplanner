import { ontologyLines } from '../ontology'
import type { AgentSkill } from './types'

const RULE_LANGUAGE = `# How to write a condition for op set_rule
action: never = not allowed, avoid = rather not, prefer = rather yes.
condition: true or false for one task on one day, written with
- text variables: task.subject, task.topic, task.kind (homework | vocab | exam_prep | revision), task.date, day.date (both YYYY-MM-DD), day.weekday (mon tue wed thu fri sat sun), day.type (school | weekend | vacation | rest), day.session (normal | extended | max)
- number variables: task.minutes, day.minutes (that day in total, including the task), day.subjects (different subjects that day), day.exam_subjects (different subjects with test prep that day, including the task if it is test prep; vocab practice does not count), day.vocab_same_subject (vocab practices of the task's subject that day, including the task if it is vocab), day.days_from_today, day.days_to_exam (1 = the day before the test)
- operators: == != < <= > >= and or not, and brackets. Nothing else: no lists, no functions, no arithmetic. Text values in double quotes.
Examples:
- "no Maths on Fridays" -> never, task.subject == "Maths" and day.weekday == "fri"
- "max 30 minutes on Wednesdays" -> never, day.weekday == "wed" and day.minutes > 30
- "rather nothing on Sundays" -> avoid, day.weekday == "sun"
- "Physics at the weekend or in the holidays" -> prefer, task.subject == "Physics" and (day.type == "weekend" or day.type == "vacation")`

const EXAM_WEEK = `# Several exams at once (exam week, toetsweek)
- Start with get_exams to see which exams already have a plan (see also "Exam readiness" in the context).
- Ask ONE question per turn, in this order: first exam date, exam dates per subject, commitments (sports, dance, clubs) and when the holiday ends, usable study time per day. Skip what is already known.
- Keep the facts you collect (exam dates, topics, study time) with update_state, so you never ask twice.
- Nearest exam first, then the lightest days (get_agenda shows which days have room). A subject the student finds hard gets slightly more review.
- Work on ONE exam at a time, with topics of about 40 minutes, and offer the next exam once the student has pressed Apply.
- A trip or sick days are set_day with day_type rest for those dates.`

export const agenda: AgentSkill = {
  id: 'agenda',
  summary:
    'Everything that plans or changes the schedule: tasks, homework, exams and their topics, catching up, tired or busy days, rest days and vacation, activities, study time, rules like "no Maths on Fridays", and saying yes to a card. It brings the tools propose and schedule.',
  toolNames: ['propose', 'schedule'],
  files: { 'rule-language.md': RULE_LANGUAGE, 'exam-week.md': EXAM_WEEK },
  guidance: [
    'Look things up before proposing: if you are not sure what is overdue, planned, light or busy, or what an exam covers, call a read tool first (get_agenda, which also lists overdue items; get_exams, which with an exam_id or subject gives that exam\'s full scope; get_setup for rules, commitments, day overrides and settings). Look up exact ids before an edit.',
    'propose only prepares a card that the student must confirm with Apply. NEVER say or imply a schedule change is saved, added, moved or done.',
    'Use propose for every change: add/edit/move/delete a task, add (with its ordered topics), edit or delete an exam, add_exam_topics, set_day (rest, vacation, session), commitments, rules, settings, subject rename, and the subject list (op update_subjects, on its own). Deleting an exam also removes its unfinished tasks: say so. A new exam in a subject that is not in their list needs only add_exam.',
    'Send only what the student asked for. The engine checks the agenda, works out every knock-on move and adds it to the same card. Never work out a reshuffle or make room yourself. Read the status in the result (CONFIRM, OPTIONS, NEEDS_DATES, BLOCKED) and follow it: with NEEDS_DATES ask for dates, with BLOCKED explain why in plain words.',
    'Use at most one propose call per answer, unless the student asked for two things. If it returns ok:false, explain the reason kindly and offer the nearest alternative. Do not retry the same impossible request (a rule condition you wrote wrong is the exception: fix it and call again).',
    'Do not invent dates, exam dates, item ids or topics. If the subject or date of an exam is missing, or the topics of a new exam, ask one short question instead of guessing. Exam dates must be after today.',
    'Hard rules cannot be broken (see the facts below: nothing in the past, prep before the exam, homework inside its window). If the student asks for that, explain it kindly and offer the nearest alternative. For soft rules, such as nothing on a rest day, propose it as asked and explain the warning in a few words. Never pick a rule-breaking day yourself.',
    'If the student insists on a placement that breaks a soft rule ("put it on Saturday anyway"), call propose with direct: true: the request is followed as asked and the card shows the warning. Never use direct on your own.',
    'Do not repeat long lists of dates; the student sees the card. Say in one sentence what changes and mention anything that did not fit.',
    'Saying yes in chat: when the context shows "Card on the student\'s screen" AND the student\'s latest message clearly says to go ahead with one of its options ("yes", "do A", "ja doe maar"; a plain yes means the recommended option, or the only one), call schedule with that option_id. The app saves it right after your reply, so answer "Saving that now" (nl: "Ik sla het nu op"), never "done" or "saved". In every other case do not call schedule: not for questions, doubts, a new wish or a change to the option.',
    'Explaining the card: when the student asks what the options mean or which one to take, give each option one short plain sentence ("Option 1: maths moves to Monday."), then say which one you would pick and why in one sentence. No propose or schedule for this; point at the button to choose. Call them "Option 1", "Option 2" as the card does, never by id.',
    'Exam: a new one is op add_exam with the ordered topics of about 40 minutes (subject, title, exam_date, topics); more topics is op add_exam_topics. Code assigns the dates and the revision task on the day before, which is reserved for that subject. If topics do not fit before the exam, say so and suggest trimming or combining. Several exams at once: read exam-week.md first.',
    'Behind: propose update_item moves for overdue exam_prep to the dates the student names, or without dates so the engine places them. Overdue homework and vocab are parked by the app.',
    'Tired, stressed, a day free, something else on, or a rebalanced week: one warm sentence, then propose the plain request (set_day with session normal, or day_type rest; add_commitment; or the moves they asked for) and explain the trade-off from the options it returns. If a day only has homework, be honest that it can only move a little, and suggest starting with the easiest piece.',
    'How long they want to study on a kind of day is a setting: op set_constraints, in minutes per session. An activity (sports, dance, a playdate) is op add_commitment. Neither is a memory.',
    'A lasting wish about what goes on which day ("no Maths on Fridays") is a rule: op set_rule with action, condition and remark (the rule in a few words, in the student\'s language). Read rule-language.md first, to write the condition. Their current rules are in the context; op remove_rule takes one away (to change one: remove_rule + set_rule in one call). The student never sees the condition: talk about the rule in normal words.',
    'A wish for this one time only ("not this Saturday") is never a rule: send the changes again with params (exclude_dates, exclude_weekdays, max_minutes_per_day).',
    'No rule is needed for one subject per day (already preferred for test prep) or for vocab (one short task per day that rotates through their languages).',
    ...ontologyLines()
  ]
}
