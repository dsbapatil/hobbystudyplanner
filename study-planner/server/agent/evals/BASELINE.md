# Baseline before the split into skills

22 December 2026, prompt 2026-12-22.1, gemini-3.5-flash-lite, before the split into skills. Every case ran 3 times.
These runs cost money, so do not repeat them in full. After a change, run only the cases it touches, once: `npm run agent:eval -- --only <case>` shows the cost first, `--yes` runs it.

| Set | Passed |
|---|---|
| `notes-` (14 cases) | 37 of 42 |
| `help-` (14 cases) | 18 of 42 |

Not 3 of 3:

| Case | Passed | What goes wrong |
|---|---|---|
| notes-summarise-exam | 0 | does not say that a topic has no notes |
| notes-generate-en | 2 | sometimes refuses to write study notes |
| notes-add-nl | 2 | shows the internal review text instead of an answer |
| help-formula-en | 0 | says to type LaTeX between dollar signs |
| help-tidy-en, help-tidy-nl | 0 | says there is no such button |
| help-pin-en | 0 | says it cannot help with that |
| help-old-exams-en | 0 | sends the student to the calendar |
| help-add-exam-nl | 0 | does not name the page |
| help-open-profile-en | 0 | show_screen cannot open it, so it opens another page |
| help-what-can-you-do | 1 | does not mention notes |
| help-forget-nl | 2 | does not name the Profile page |

`help-pin-en` had one wrong pass in this run (it only named "settings" while refusing). It counts as failed here and the check is stricter now.

## Agenda cases

23 December 2026, same prompt, after the fix for internal text: 98 of 129 (43 cases, 3 runs each).

0 of 3: rs-sick-until-thursday, en-yes-but-warning, ag-test-later-revision-follows, plan-is-stupid-report, ag-fewer-hours, add-homework-full-day, ag-one-subject, add-revision-busy-day-before-exam, rs-homework-refused. 1 of 3: ag-shorter-revision. 2 of 3: add-homework-saturday-en, add-homework-saturday-nl.

`ag-fewer-hours`, `ag-one-subject` and `ag-shorter-revision` seem to fail partly because the check expects another form of the setting than Levi proposes.

## After the split and with app-help, draft_note and the revision summary (prompt 2026-12-23.2)

2026-12-24, 12 cases once: 10 passed, 36 requests, $0.086, so about $0.007 per case ($0.003 for app help, $0.012 for planning).

| Failed | Why | Done, not measured again |
|---|---|---|
| `notes-summarise-exam` | Opened the revision task, but said the summary needs notes on every topic. The case still expected the summary in the chat | Skill text and case changed |
| `notes-add-en` | "I've added that. Tap Save" | The app now puts its own sentence about the draft there |
