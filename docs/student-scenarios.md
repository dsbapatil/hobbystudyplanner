# AI Study Companion — Student Life Scenario Catalogue

Status: **INPUT / REFERENCE** (product analysis, not a spec). Related: [agent-composable-ui-design.md](agent-composable-ui-design.md) (UI impact, section 12).

**Target audience:** Students aged 14–16
**Purpose:** Identify real-life school situations where AI can add value to a study planner.

## 1. Normal Daily Routine

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| A1 | Normal day | What do I have today? | Summarise today's priorities. |
| A2 | Ready to study | Let's start. | Help choose the first task. |
| A3 | Making progress | I've finished Biology. | Acknowledge progress and suggest the next task. |
| A4 | Finished early | I'm done already. | Suggest optional revision or free time. |
| A5 | Day completed | Everything is done! | Celebrate and preview tomorrow. |
| A6 | Study ahead | Can I do tomorrow's work today? | Check feasibility and propose moving eligible work forward. |

## 2. Falling Behind Schedule

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| B1 | One missed task | I didn't finish yesterday. | Explain catch-up options. |
| B2 | Multiple missed tasks | I have too much pending. | Prioritise and propose a recovery plan. |
| B3 | Approaching exam | My exam is in two days and I'm not ready. | Assess remaining preparation and prioritise. |
| B4 | Insufficient capacity | There isn't enough time before my exam. | Explain trade-offs and realistic options. |
| B5 | Repeated delays | I keep postponing Mathematics. | Identify the pattern and suggest a smaller approach. |
| B6 | Missed entire day | I didn't study yesterday. | Help recover without overloading today. |
| B7 | Lost confidence | I'll never finish everything. | Reduce the problem to manageable steps. |

## 3. Emotional and Energy Situations

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| C1 | Happy | I'm in a good mood! | Encourage productive use of the energy. |
| C2 | Motivated | I feel like studying today. | Help build momentum. |
| C3 | Tired | I'm exhausted. | Suggest a lighter day or break. |
| C4 | Stressed | I have too many things to do. | Reduce overwhelm and prioritise. |
| C5 | Sad | I'm having a bad day. | Respond empathetically without pressure. |
| C6 | Frustrated | I just can't understand this. | Identify the difficulty and offer a smaller step. |
| C7 | Anxious | I'm nervous about tomorrow's test. | Organise final preparation and reduce uncertainty. |
| C8 | Bored | I hate studying this subject. | Suggest a different learning approach. |
| C9 | Disappointed | I studied but got a bad mark. | Encourage reflection and improvement. |
| C10 | Overwhelmed | I don't know where to begin. | Identify one manageable action. |

*Guardrail: AI provides supportive study-related responses, does not diagnose mental-health conditions, and encourages talking to a trusted adult when appropriate.*

## 4. Planning Difficulties

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| D1 | No idea where to start | I have lots of homework. | Gather tasks and prioritise. |
| D2 | New to planning | How do I organise my studies? | Guide the student through creating a plan. |
| D3 | Large assignment | I have to write a History report. | Break it into manageable activities. |
| D4 | Exam preparation | How should I prepare for Biology? | Split syllabus into revision topics. |
| D5 | Multiple exams | I have Maths, French and Physics exams. | Balance preparation across subjects. |
| D6 | Unclear workload | I don't know how much I need to study. | Help estimate the workload. |
| D7 | Prioritisation | What should I do first? | Consider deadlines, difficulty and available capacity. |

## 5. Execution and Discipline Difficulties

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| E1 | Procrastination | I'll start later. | Suggest a small starting action. |
| E2 | Cannot get started | I keep looking at my books. | Help overcome the initial barrier. |
| E3 | Distraction | I keep checking my phone. | Suggest practical distraction-reduction techniques. |
| E4 | Task feels too big | This chapter is too much. | Break it into smaller chunks. |
| E5 | Loses concentration | I can't focus anymore. | Suggest a break or alternative approach. |
| E6 | Slow progress | This is taking longer than expected. | Reassess the task and adjust the plan. |
| E7 | Keeps switching subjects | I can't stick to one thing. | Establish a manageable sequence. |
| E8 | Perfectionism | I can't move on until it's perfect. | Encourage an appropriate stopping point. |
| E9 | Starts but doesn't finish | I always leave things halfway. | Identify the blocker and suggest a completion strategy. |

## 6. Motivation and Willingness to Study

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| F1 | No motivation | I don't want to study today. | Understand the reason without judging. |
| F2 | Wants a day off | Can I take today off? | Explain implications and offer alternatives. |
| F3 | Wants to skip a subject | I don't want to do French. | Understand why and suggest a manageable alternative. |
| F4 | Wants to quit | I can't be bothered anymore. | Offer support without guilt or pressure. |
| F5 | Prefers entertainment | I'd rather play games. | Help balance commitments and free time. |
| F6 | Repeated avoidance | I haven't studied for three days. | Explore what's making studying difficult. |

## 7. Mood-Based and Energy-Based Subject Selection

**Key scenario:** The student's planned subject might not be the best subject for their current state of mind.

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| M1 | Tired of planned subject | I don't feel like doing Maths. | Suggest a less demanding alternative if feasible. |
| M2 | Low concentration | I can't concentrate on Physics. | Suggest a subject requiring less intensive concentration. |
| M3 | Creative mood | I feel like doing something creative. | Suggest suitable creative school activities. |
| M4 | Highly motivated | I want to challenge myself. | Suggest a difficult or high-priority topic. |
| M5 | Bored with subject | I'm bored with French. | Offer another subject or learning activity. |
| M6 | Stressed by subject | Maths is stressing me out. | Suggest temporarily switching subjects. |
| M7 | Relaxed mood | I feel like reading something. | Suggest suitable reading or revision activities. |
| M8 | Wants variety | Can we do something different? | Offer alternative subjects. |

AI should balance three considerations:

1. **Planned activity:** What was originally scheduled?
2. **Current preference:** What does the student feel capable of or interested in doing?
3. **Academic priority:** What needs attention based on deadlines and upcoming exams?

AI should check available alternatives, fixed homework, exam deadlines and future capacity before proposing a change.

The student remains in control and approves schedule changes.

## 8. New Assignments, Projects and Commitments

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| G1 | New homework | I got Maths homework due tomorrow. | Add and account for the task. |
| G2 | Large project | I have a History project due in two weeks. | Break it into milestones. |
| G3 | Group assignment | We have a group presentation. | Organise personal responsibilities and deadlines. |
| G4 | New presentation | I need to prepare a presentation. | Break preparation into steps. |
| G5 | Deadline changed | The teacher moved the deadline forward. | Reassess the plan. |
| G6 | Unexpected test | We have a test next week. | Create a preparation proposal. |
| G7 | Multiple new assignments | I got three new assignments today. | Assess workload and prioritise. |
| G8 | Extracurricular activity | I have dance practice tomorrow. | Account for reduced study availability. |
| G9 | School trip | I'm away for three days. | Reassess affected study days. |

## 9. Learning Difficulties

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| H1 | Doesn't understand | I don't understand this Physics topic. | Explain at the appropriate school level. |
| H2 | Difficult subject | I'm really bad at Maths. | Identify the specific knowledge gap. |
| H3 | Needs revision | I forgot what we learned last month. | Suggest targeted revision. |
| H4 | Wants practice | Can you test me on Biology? | Generate a short quiz. |
| H5 | Exam readiness | Am I ready for my exam? | Ask diagnostic questions and identify weak areas. |
| H6 | Homework assistance | I don't know how to solve this. | Guide through reasoning instead of simply giving answers. |
| H7 | Different explanation | I don't understand your explanation. | Try another explanation or example. |
| H8 | Language difficulty | I don't understand this French vocabulary. | Provide targeted practice. |

## 10. School Calendar and Life Transitions

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| I1 | Exam season | I have five exams next week. | Distribute preparation. |
| I2 | Holiday approaching | Next week is vacation. | Help finish urgent work before the holiday. |
| I3 | Returning from holiday | I haven't studied for two weeks. | Help restart gradually. |
| I4 | New school term | School starts again Monday. | Help establish a routine. |
| I5 | Timetable change | My Wednesday schedule changed. | Account for new availability. |
| I6 | Busy school week | This week is really busy. | Identify the most important commitments. |

## 11. Progress, Confidence and Reflection

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| J1 | Proud of progress | I've done so much this week! | Recognise progress. |
| J2 | Losing confidence | I'm not improving. | Review progress and identify achievable goals. |
| J3 | Poor exam result | I got a bad grade. | Encourage reflection and recovery planning. |
| J4 | Wants improvement | I want better marks. | Define practical study habits. |
| J5 | Weekly reflection | How was my week? | Summarise completion and challenges. |
| J6 | Inconsistent habits | Some days I study, some days I don't. | Identify patterns and suggest adjustments. |
| J7 | Goal setting | I want to improve my French. | Define a realistic goal and plan. |

## 12. Exam Lifecycle Management

An exam is not just a deadline. The student's needs change before, during and after the examination.

### 12.1 Week Before Exam

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| EX1 | Syllabus coverage | I still have lots of topics left. | Assess remaining syllabus and prioritise. |
| EX2 | Multiple subjects | I have several exams coming up. | Balance preparation across subjects. |
| EX3 | Preparation confidence | I don't know if I'm ready. | Assess preparation progress. |
| EX4 | Competing homework | I also have regular homework. | Balance homework and exam preparation. |
| EX5 | Revision strategy | How should I revise? | Suggest suitable revision techniques. |

### 12.2 One or Two Days Before Exam

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| EX6 | Nervous before exam | I'm nervous about tomorrow. | Provide reassurance and structure. |
| EX7 | Unfinished topics | I haven't covered everything. | Prioritise remaining topics realistically. |
| EX8 | Last-minute revision | What should I revise first? | Suggest high-priority revision. |
| EX9 | Knowledge testing | Can you test me? | Generate a short knowledge check. |
| EX10 | Overloaded preparation | I have too much to revise tonight. | Reduce workload and avoid unnecessary overload. |

### 12.3 Exam Day

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| EX11 | Quick revision | What should I revise this morning? | Offer a brief revision checklist. |
| EX12 | Exam anxiety | I'm really nervous. | Encourage and reassure. |
| EX13 | Last-minute question | I forgot this topic. | Provide a concise explanation if useful. |
| EX14 | Exam-day planning | I have an exam today. | Avoid unnecessary additional study commitments. |
| EX15 | Multiple exams | I have another exam tomorrow. | Keep the next exam in consideration. |

### 12.4 Immediately After Exam

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| EX16 | Relief | Finally finished! | Acknowledge and encourage a break. |
| EX17 | Thinks it went badly | I think I failed. | Provide reassurance without making assumptions. |
| EX18 | Feels confident | That exam was easy! | Recognise the positive experience. |
| EX19 | Wants to discuss questions | I found some questions difficult. | Help discuss concepts without increasing anxiety. |
| EX20 | Next exam approaching | My next exam is tomorrow. | Help shift focus appropriately. |

### 12.5 After Exam Results

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| EX21 | Good result | I got a great grade! | Celebrate achievement. |
| EX22 | Disappointing result | I got a bad grade. | Encourage reflection and recovery. |
| EX23 | Wants to understand mistakes | Why did I lose marks? | Help analyse mistakes. |
| EX24 | Knowledge gaps | I struggled with certain topics. | Identify areas needing revision. |
| EX25 | Wants improvement | How can I do better next time? | Suggest practical improvements. |

### 12.6 Exam Week

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| EW1 | Several exams this week | I have three exams this week. | Prioritise subjects. |
| EW2 | Two exams tomorrow | I have two exams tomorrow. | Balance remaining preparation. |
| EW3 | Exam today, another tomorrow | I have an exam today and another tomorrow. | Adjust focus appropriately. |
| EW4 | One exam finished | I finished Biology. | Reallocate preparation to upcoming exams. |
| EW5 | Bad first exam | My first exam went badly. | Restore confidence and refocus. |
| EW6 | Too much syllabus | I have too much left. | Identify essential topics. |
| EW7 | Different confidence levels | I'm confident in Biology but not Maths. | Allocate attention according to knowledge gaps. |
| EW8 | Exam fatigue | I'm exhausted halfway through exam week. | Suggest realistic workload reduction and recovery. |

### 12.7 Additional Exam Events

| ID | Scenario | Expected AI behaviour |
|---|---|---|
| EX26 | Exam timetable announced | Create an overall preparation plan. |
| EX27 | Exam postponed | Adjust the preparation schedule. |
| EX28 | Exam cancelled | Remove or repurpose pending preparation. |
| EX29 | Unexpected oral examination | Suggest oral preparation and practice. |
| EX30 | Practical examination | Focus on practical preparation. |
| EX31 | Consecutive exam days | Balance preparation and recovery. |
| EX32 | Study fatigue | Adjust workload and encourage recovery. |
| EX33 | No exams for several weeks | Maintain a sustainable routine. |

## 13. Rest Days and No-Study Days

A good study planner should understand when not studying is the right choice.

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| NS1 | Planned rest day | Today is my day off. | Respect the day off. |
| NS2 | Free weekend | I have nothing urgent. | Encourage relaxation. |
| NS3 | Sick day | I'm not feeling well. | Suggest pausing and reassessing. |
| NS4 | Family event | I have a family event today. | Account for unavailable time. |
| NS5 | School holiday | I'm on vacation. | Switch to vacation mode. |
| NS6 | Mentally exhausted | I need a break. | Suggest rest without guilt. |
| NS7 | Finished early | I've completed everything ahead of time. | Encourage free time. |
| NS8 | Unplanned day off | I don't want to study today. | Explain implications without forcing study. |

## 14. Additional Situations and Edge Cases

| ID | Scenario | Student situation | Expected AI behaviour |
|---|---|---|---|
| X1 | Multiple conflicting deadlines | Everything is due around the same time. | Identify conflicts and prioritise. |
| X2 | Parent expectations | My parents want me to study more. | Help clarify commitments and communicate constructively. |
| X3 | Teacher feedback | My teacher says I need to improve. | Convert feedback into practical actions. |
| X4 | Missed school | I was absent for two days. | Identify missing work and organise catch-up. |
| X5 | School workload changes | We have more homework than usual. | Reassess capacity. |
| X6 | Unexpected personal commitment | Something came up today. | Adapt the plan. |
| X7 | Uncertain deadlines | I don't know when this is due. | Ask for clarification before scheduling. |
| X8 | Wants to change study routine | My current routine isn't working. | Review and propose adjustments. |

---

## 15. AI Value-Add Capability Map

| Capability | What AI contributes |
|---|---|
| Situation understanding | Understand what the student is experiencing. |
| Context awareness | Consider schedule, deadlines and current priorities. |
| Personalised planning | Create plans based on individual circumstances. |
| Adaptive scheduling | Suggest changes when circumstances change. |
| Subject selection | Balance planned work with mood, energy and priorities. |
| Task decomposition | Break large assignments into manageable steps. |
| Prioritisation | Help decide what matters most. |
| Motivation and coaching | Help students get started and maintain momentum. |
| Emotional support | Respond appropriately to frustration, stress and disappointment. |
| Learning assistance | Explain, quiz and identify knowledge gaps. |
| Exam preparation | Support preparation, exam week and recovery. |
| Reflection | Help students understand their progress and habits. |

## 16. Product and Architecture Principles

1. **Rules first, AI where judgement is needed.** Scheduling constraints, deadlines, daily capacity and validation remain deterministic.
2. **Understand before acting.** AI should understand the student's situation before recommending an intervention.
3. **Context matters.** Consider current schedule, upcoming exams, available capacity and student preferences.
4. **Plans should be flexible.** A timetable is a guide, not an obligation that ignores real-life circumstances.
5. **Mood and energy matter.** The student should be able to request another subject or a lighter activity, provided academic commitments remain manageable.
6. **Rest is productive too.** AI should not constantly push students to study more.
7. **Student remains in control.** Meaningful schedule changes are proposals requiring approval.
8. **No unnecessary AI.** Deterministic rules should handle obvious situations.
9. **Age-appropriate behaviour.** Encouraging, respectful, non-judgmental and supportive communication.
10. **Consistent experience.** AI recommendations should translate into appropriate actions and UI adaptations, not just conversational responses.

## 17. Overall Product Vision

The product should evolve from a traditional Study Planner into an **AI Study Companion**.

A traditional planner answers: What should I study today? When should I study? What is overdue?

An AI Study Companion additionally answers: Why am I struggling today? What should I do given my current situation? Can I study another subject instead? How can I get back on track? How can I make studying easier? What should I do when my plans change? When should I take a break? Am I adequately prepared for my exams?

**The central product principle:** AI should understand the student's situation, help them make sensible decisions, and support them in taking the next manageable step.

The objective is not to make students follow a schedule perfectly. It is to help them develop sustainable study habits, confidence, independence and better learning outcomes.
